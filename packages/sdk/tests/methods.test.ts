import { afterAll, describe, expect, test } from 'bun:test'
import { context, createContextKey } from '@opentelemetry/api'
import { layerOf, traceJob, traceService } from '../src'
import { recordSpans } from './recorder'
import * as recorderModule from './recorder'

const recorder = recordSpans({ tenant: 'guard', validateCart: 'middleware' })
afterAll(recorder.stop)

const names = async (run: () => unknown) => (await recorder.inRequest(run)).map((span) => span.name)
const slow = () => Bun.sleep(3)

class Repository {
  async load() {
    await slow()
    return this.constructor.name
  }
}
class Orders extends Repository {
  #tax = 7
  static async open() {
    await slow()
    return new Orders()
  }
  get total() {
    throw new Error('getters must not be read while wrapping')
  }
  async price() {
    await slow()
    return this.#tax
  }
  quick() {
    return 1
  }
  async nested() {
    return this.load()
  }
  async repeat(rounds: number): Promise<void> {
    await (rounds > 1 ? this.repeat(rounds - 1) : slow())
  }
}
class Untouched extends Repository {}
traceService(Orders)

describe('traceService', () => {
  test('times static methods, own methods and inherited ones without changing return values', async () => {
    const seen = await names(async () => {
      const orders = await Orders.open()
      expect(await orders.price()).toBe(7)
      expect(await orders.load()).toBe('Orders')
    })
    expect(seen).toEqual(['Orders.open', 'Orders.price', 'Orders.load'])
  })

  test('an error lists its callers, with one line of the SDK for each traced method', async () => {
    class Checkout {
      pay() {
        // Bun leaves out a function that only returns what another one gives
        const paid = this.charge()
        return paid
      }
      charge() {
        throw new Error('The card was declined')
      }
    }
    traceService(Checkout)
    let stack = ''
    await recorder.inRequest(async () => {
      try {
        new Checkout().pay()
      } catch (error) {
        stack = (error as Error).stack!
      }
    })
    const callers = stack.split('\n').slice(1, 5)
    const ours = callers.map((line) => line.includes('/sdk/src/'))
    expect(ours, stack).toEqual([false, true, false, true])
  })

  test('an object without a name of its own is called after its class', async () => {
    const orders = new Untouched()
    traceService(orders as unknown as typeof Untouched)
    expect(await names(() => orders.load())).toEqual(['Untouched.load'])
  })

  test('an inherited method is named after the class that has it, also when the parent was traced before', async () => {
    class Archive extends Repository {}
    class Invoices extends Archive {}
    traceService(Archive)
    traceService(Invoices)
    expect(await names(() => new Archive().load())).toEqual(['Archive.load'])
    expect(await names(() => new Invoices().load())).toEqual(['Invoices.load'])
  })

  test('another class with the same parent is not measured', async () => {
    expect(await names(() => new Untouched().load())).toEqual([])
  })

  test('a loop that calls itself is traced 100 rounds deep, so an endless one does not fill the memory', async () => {
    expect(await names(() => new Orders().repeat(300))).toHaveLength(100)
  })

  test('a method that ends at once is not sent, unless slow work inside needs to show who called it', async () => {
    const orders = new Orders()
    expect(await names(() => orders.quick())).toEqual([])
    const [inner, outer] = await recorder.inRequest(() => orders.nested())
    expect([outer!.name, inner!.name]).toEqual(['Orders.nested', 'Orders.load'])
    expect(inner!.parentSpanContext?.spanId).toBe(outer!.spanContext().spanId)
  })

  test('a method that ends at once but fails is sent, and the caller gets the same error', async () => {
    const error = new Error('down')
    const stock = traceService(
      {
        check() {
          throw error
        },
      },
      'stock',
    )
    expect(await names(() => expect(() => stock.check()).toThrow(error))).toEqual(['stock.check'])
  })

  test('an error still says who called the function that failed', async () => {
    const repository = traceService(
      {
        async find() {
          await slow()
          throw new Error('no such order')
        },
      },
      'repository',
    )
    const service = traceService(
      {
        async findOrder() {
          return await repository.find()
        },
      },
      'service',
    )
    async function showOrder() {
      return await service.findOrder()
    }
    let stack = ''
    await recorder.inRequest(() => showOrder().catch((error: Error) => (stack = error.stack!)))
    const callers = ['find', 'findOrder', 'showOrder'].map((name) =>
      stack.search(RegExp(`at (async )?${name} `)),
    )
    expect(callers).not.toContain(-1)
    expect(callers).toEqual(callers.toSorted((a, b) => a - b))
  })

  test('an object that cannot be changed works as before, without being measured', () => {
    const frozen = Object.freeze({ total: () => 1 })
    expect(traceService(frozen, 'frozen').total()).toBe(1)
    expect(traceService(recorderModule, 'module').recordSpans).toBeFunction()
  })

  test('a class inside an object stays the class that it is', () => {
    class Order {
      static #price = 5
      static make() {
        return new this(this.#price)
      }
      constructor(readonly price: number) {}
    }
    const models = traceService({ Order }, 'models')
    expect(models.Order).toBe(Order)
    expect(models.Order.make()).toEqual(new Order(5))
  })

  test('a class whose name the build took away has the names of its methods', async () => {
    const Orders = traceService(
      class {
        async find() {
          await slow()
        }
      },
    )
    expect(await names(() => new Orders().find())).toEqual(['find'])
  })

  test('a single function is a service too', async () => {
    const find = traceService(async (id: number) => {
      await slow()
      return id
    }, 'find order')
    expect(await names(async () => expect(await find(7)).toBe(7))).toEqual(['find order'])
  })

  test('an object that refuses to be looked at still loads', () => {
    const refuse = () => {
      throw new Error('no')
    }
    for (const trap of ['ownKeys', 'getOwnPropertyDescriptor', 'defineProperty', 'getPrototypeOf']) {
      const service = new Proxy({ find: () => 7 }, { [trap]: refuse })
      expect(traceService(service, 'orders').find()).toBe(7)
    }
  })

  test('a method is still no constructor', () => {
    const { total, load } = traceService({ total() {}, load: async () => {} }, 'orders')
    for (const method of [total, load]) {
      expect(method).not.toHaveProperty('prototype')
      expect(() => Reflect.construct(method, [])).toThrow(TypeError)
    }
  })

  test('outside a request, methods work normally without being measured', async () => {
    expect(await new Orders().price()).toBe(7)
  })
})

test('every background job is its own trace, even when started from a request', async () => {
  const send = traceJob('receipts', async (id: number) => {
    await new Orders().price()
    return id
  })
  const spans = await recorder.inRequest(async () => expect(await send(5)).toBe(5))
  const job = spans.find((span) => span.name === 'receipts')!
  const price = spans.find((span) => span.name === 'Orders.price')!
  expect(job.parentSpanContext).toBeUndefined()
  expect(price.spanContext().traceId).toBe(job.spanContext().traceId)
})

test('a value that another library puts in the context reaches every step inside, and stays out of the others', async () => {
  const key = createContextKey('tenant')
  const orders = new Orders()
  const seen: unknown[] = []
  class Tenants {
    enter = () => context.with(context.active().setValue(key, 'a'), () => orders.nested().then(this.look))
    look = () => void seen.push(context.active().getValue(key))
  }
  const tenants = traceService(new Tenants(), 'tenants')
  const spans = await recorder.inRequest(async () => {
    await tenants.enter()
    tenants.look()
  })
  expect(seen).toEqual(['a', undefined])
  const [load, nested, enter] = spans
  expect([load!.name, nested!.name, enter!.name]).toEqual(['Orders.load', 'Orders.nested', 'tenants.enter'])
  expect(nested!.parentSpanContext?.spanId).toBe(enter!.spanContext().spanId)
})

test('the layer of a function comes from its name and can be corrected with the layers option', () => {
  const guess = (name: string) => layerOf(name, 'middleware')
  expect(['requireUser', 'jwtAuth', 'isAdmin'].map(guess)).toEqual(['guard', 'guard', 'guard'])
  expect(['validateBody', 'jsonParser'].map(guess)).toEqual(['pipe', 'pipe'])
  expect(['cors', 'issue', 'canvas', 'logger'].map(guess)).toEqual(Array(4).fill('middleware'))
  expect(['tenant', 'validateCart'].map(guess)).toEqual(['guard', 'middleware'])
})

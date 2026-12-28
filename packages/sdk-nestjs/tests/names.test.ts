import { expect, test } from 'bun:test'
import { runInThisContext } from 'node:vm'
import { mixin } from '@nestjs/common'
import { classNameOf, nameOfSubject } from '../src/names'

/** The class as a bundler writes it, where `n` is what sets its name */
const bundled = (source: string) => mixin(runInThisContext(`((n) => ${source})`)(() => {}))

class Guard {
  canActivate = () => true
}

test('a class from a mixin has the name it was written with, and not a random one', () => {
  class MixinAuthGuard extends Guard {}
  class RoleGuardMixin extends Guard {}
  expect([mixin(MixinAuthGuard), mixin(RoleGuardMixin)].map(classNameOf)).toEqual(['AuthGuard', 'RoleGuard'])
})

test.each([
  ['the name that the bundler kept', 'class e{static{n(this,"MixinAuthGuard")}}', 'AuthGuard'],
  ['the short name', 'class e{canActivate(){}}', 'e'],
  ['the name of the function it became', 'function MixinAuthGuard(){}', 'AuthGuard'],
])('a class from a mixin that a build has changed has %s', (_, source, name) => {
  expect(classNameOf(bundled(source))).toBe(name)
})

test('a class without a name is called like the class it extends', () => {
  class OrderGuard extends Guard {}
  expect(classNameOf(mixin(class extends OrderGuard {}))).toBe('OrderGuard')
  expect(classNameOf(bundled('class{}'))).toBe('class')
})

test.each([
  ['stock.reserve', 'stock.reserve'],
  ['orders.42.paid', 'orders.:id.paid'],
  ['devices/0f8fad5b-d9cb-469f-a165-70867728950e/on', 'devices/:id/on'],
  ['orders-v2.created', 'orders-v2.created'],
  [{ cmd: 'sum' }, '{"cmd":"sum"}'],
  [{ cmd: 'find', userId: 42 }, '{"cmd":"find","userId"::id}'],
  ['sms.+66812345678.sent', 'sms.:id.sent'],
  ['user.ann.lee@example.com.paid', ':id'],
])('what a message is sent to has the same name for every id and person: %p', (pattern, name) => {
  expect(nameOfSubject(pattern)).toBe(name)
})

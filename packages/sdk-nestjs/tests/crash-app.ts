import 'reflect-metadata'
import { Injectable, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { VittasModule } from '@vittas/nestjs'

@Injectable()
class Database {
  constructor() {
    throw new Error('Cannot reach the database')
  }
}

@Module({ imports: [VittasModule.forRoot()], providers: [Database] })
class AppModule {}

const app = await NestFactory.create(AppModule)
await app.listen(Number(process.env.PORT))
console.log('listening')

import 'reflect-metadata'
import { Injectable, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { VitthasModule } from '@vitthas/nestjs'

@Injectable()
class Database {
  constructor() {
    throw new Error('Cannot reach the database')
  }
}

@Module({ imports: [VitthasModule.forRoot()], providers: [Database] })
class AppModule {}

const app = await NestFactory.create(AppModule)
await app.listen(Number(process.env.PORT))
console.log('listening')

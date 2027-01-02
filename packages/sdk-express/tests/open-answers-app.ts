import { vittas } from '@vittas/express'
import {
  acceptSockets,
  EVENTS,
  LINES,
  writeBroken,
  writeNothing,
  writeParts,
} from '@vittas/testing/open-answers-app'
import express from 'express'

const app = vittas(express())
app.get('/events', (_, response) => writeParts(response, EVENTS))
app.post('/tools', (_, response) => writeParts(response, EVENTS))
app.post('/words', (_, response) => writeParts(response, LINES))
app.get('/silence', (_, response) => writeNothing(response))
app.get('/export', (_, response) => writeParts(response, 'text/csv'))
app.get('/broken', (_, response) => writeBroken(response))
app.all('/order', (_, response) => void response.json({ id: 1 }))

acceptSockets(app.listen(Number(process.env.PORT), () => console.log('listening')))

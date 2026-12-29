import type { NextApiRequest, NextApiResponse } from 'next'

export default function handler({ query }: NextApiRequest, response: NextApiResponse) {
  if (query.id === 'fails') throw new Error('The API route failed')
  response.status(200).json({ id: query.id })
}

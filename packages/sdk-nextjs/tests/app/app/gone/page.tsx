import { notFound } from 'next/navigation'

export default async function GonePage() {
  await Promise.resolve()
  notFound()
}

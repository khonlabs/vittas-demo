import type { GetServerSideProps } from 'next'

export const getServerSideProps: GetServerSideProps<{ id: string }> = async ({ query }) => {
  const id = String(query.id)
  if (id === 'none') return { notFound: true }
  if (id === 'fails') throw new Error('The props failed')
  return { props: { id } }
}

export default function OldPage({ id }: { id: string }) {
  if (id === 'broken') throw new Error('The old page is broken')
  return <h1>Old {id}</h1>
}

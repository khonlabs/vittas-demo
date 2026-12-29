export default async function ItemPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params
  return <h1>{slug.join(', ')}</h1>
}

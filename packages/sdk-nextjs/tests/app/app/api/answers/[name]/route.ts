import { answerWeb } from '@vittas/testing/open-answers-app'

export const dynamic = 'force-dynamic'

const answer = async (_request: Request, { params }: { params: Promise<{ name: string }> }) =>
  answerWeb((await params).name)

export { answer as GET, answer as POST }

/** One email, however it is sent */
export type Email = {
  from: { name: string; address: string }
  to: string
  subject: string
  text: string
  html: string
  /** Stays the same on every retry */
  id: string
  /** Made from `id`, so a mailbox can show a retry once */
  messageId: string
}

/** The sender as mail headers write it */
export const addressOf = ({ name, address }: Email['from']) => `${name} <${address}>`

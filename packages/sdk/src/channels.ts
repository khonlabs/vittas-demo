import { tracingChannel, type TracingChannelSubscribers } from 'node:diagnostics_channel'

/** Before 1.5, Bun forgets a channel that nobody holds, together with its subscribers */
const channels: object[] = []

/** Someone who only cares about some of the events may leave out the others, which the types don't know */
export function listen<Message extends object>(
  name: string,
  subscribers: Partial<TracingChannelSubscribers<Message>>,
) {
  const channel = tracingChannel<Message>(name)
  channel.subscribe(subscribers as TracingChannelSubscribers<Message>)
  channels.push(channel)
}

import { tracingChannel, type TracingChannelSubscribers } from 'node:diagnostics_channel'

/**
 * Bun forgets a channel that nobody holds, before 1.5 together with its subscribers. That is work for it, so when it happens
 * after `beforeExit`, Bun says that once more, and the app cleans up twice.
 */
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

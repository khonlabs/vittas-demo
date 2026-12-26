import { tracingChannel, type TracingChannelSubscribers } from 'node:diagnostics_channel'

/** Someone who only cares about some of the events may leave out the others, which the types don't know */
export const listen = <Message extends object>(
  channel: string,
  subscribers: Partial<TracingChannelSubscribers<Message>>,
) => tracingChannel<Message>(channel).subscribe(subscribers as TracingChannelSubscribers<Message>)

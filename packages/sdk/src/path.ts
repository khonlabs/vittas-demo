/** Parts of a path that are ids, keys or email addresses, such as in `/bot<token>/sendMessage` */
const VARIABLE_SEGMENT = /^\d+$|^(?=.*\d).{8,}$|^.{32,}$|@|%40/

/** A path often has a person or a key in it, so only its shape is sent, such as `/orders/:id` */
export const shapeOf = (path: string) =>
  path
    .split('/')
    .map((segment) => (VARIABLE_SEGMENT.test(segment) ? ':id' : segment))
    .join('/')

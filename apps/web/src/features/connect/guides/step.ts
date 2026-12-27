export type Snippet = { title: string; code: string }

/** What people do between setting the variables and calling their app. */
export type GuideStep = {
  title: string
  note: string
  /** With names, people choose what fits something else that their app uses, such as its build tool. */
  snippets: Snippet[] | Record<string, Snippet[]>
}

import type { ReactNode } from 'react'
import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Html,
  Link,
  Preview,
  Row,
  Section,
  Tailwind,
  Text,
} from 'react-email'
import type { Note } from '../../message'
import { BODY, BORDER, FOREGROUND, NOTE, theme, type Tone, TONES } from './theme'

type LayoutProps = {
  /** What a list of emails shows after the subject */
  preview: string
  /** The project or organization that this is about */
  place?: string
  tone?: Tone
  /** Why this email came, and where to change that */
  notes?: Note[]
  children: ReactNode
}

/**
 * The frame of every email. Vittas often runs where the internet can't reach it, so there is no picture to load:
 * the logo is a letter, and charts are cells of a table.
 */
export const Layout = ({ preview, place, tone, notes = [], children }: LayoutProps) => (
  <Html lang="en">
    <Tailwind config={theme}>
      <Head>
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
      </Head>
      <Body className="m-0 dark:bg-dark-background">
        <Preview useTitleTag={false}>{preview}</Preview>
        {/* The background is not on the body, because that one stays light in the dark theme */}
        <Section className="table-fixed bg-background px-3 py-6 font-sans dark:bg-dark-background">
          <Container className="max-w-[600px] table-fixed">
            <Section className={`table-fixed border border-t-0 bg-card dark:bg-dark-card ${BORDER}`}>
              <Row>
                <Column
                  className={`h-1 text-[0px] leading-[4px] ${tone ? TONES[tone].fill : 'bg-primary dark:bg-dark-primary'}`}
                >
                  &nbsp;
                </Column>
              </Row>
              <Row className={`border-0 border-b ${BORDER}`}>
                <Column className="w-6 py-4 pl-5">
                  <Brand />
                </Column>
                <Column className={`py-4 pl-2.5 text-sm font-semibold ${FOREGROUND}`}>Vittas</Column>
                <Column className={`py-4 pr-5 pl-4 text-right text-xs break-words ${NOTE}`}>{place}</Column>
              </Row>
              <Section className="table-fixed px-5 pt-6 pb-8">{children}</Section>
            </Section>
            <Section className="px-5 pt-5">
              {notes.map(({ text, link, url }) => (
                <Text key={text} className={`mt-0 mb-2 text-xs leading-[18px] ${NOTE}`}>
                  {text}
                  {url && (
                    <>
                      {' '}
                      <Link href={url} className={`underline ${NOTE}`}>
                        {link}
                      </Link>
                    </>
                  )}
                </Text>
              ))}
            </Section>
          </Container>
        </Section>
      </Body>
    </Tailwind>
  </Html>
)

const Brand = () => (
  <Row className="w-6">
    <Column className="h-6 w-6 bg-primary text-center text-sm leading-6 font-bold text-primary-foreground dark:bg-dark-primary dark:text-dark-primary-foreground">
      V
    </Column>
  </Row>
)

type TitleProps = {
  /** The state in a word or two. It says in words what the color says. */
  badge: string
  tone: Tone
  /** What sent it, such as the name of the rule */
  source?: string
  title: string
  /** Where and since when */
  children?: ReactNode
}

export const Title = ({ badge, tone, source, title, children }: TitleProps) => (
  <>
    <Text className={`m-0 text-xs ${NOTE}`}>
      <span className={`inline-block px-2 py-1 font-semibold ${TONES[tone].badge}`}>{badge}</span>
      {source && <span className="pl-2.5">{source}</span>}
    </Text>
    <Heading className={`mt-3 mb-0 text-[22px] leading-7 font-semibold break-words ${FOREGROUND}`}>
      {title}
    </Heading>
    {children}
  </>
)

export const Sentence = ({ children }: { children: ReactNode }) => (
  <Text className={`mt-2 mb-0 text-sm leading-[22px] break-words ${BODY}`}>{children}</Text>
)

/** The one thing to do next. Missing when the system doesn't know its own address. */
export const OpenButton = ({ url, children }: { url: string | null; children: ReactNode }) =>
  url && (
    <Section className="pt-6">
      <Button
        href={url}
        className="bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground dark:bg-dark-primary dark:text-dark-primary-foreground"
      >
        {children}
      </Button>
    </Section>
  )

/** Plain text when there is no address to go to */
export const TextLink = ({ url, children }: { url: string | null; children: ReactNode }) =>
  url ? (
    <Link href={url} className="text-link underline dark:text-dark-link">
      {children}
    </Link>
  ) : (
    children
  )

type Stat = { label: string; value: string; note?: string }

/** The few numbers to read first, side by side */
export const Stats = ({ stats }: { stats: Stat[] }) => (
  <Row className="mt-7 table-fixed">
    {stats.map(({ label, value, note }) => (
      <Column key={label} className={`border-0 border-l pr-2 pl-3 align-top ${BORDER}`}>
        <Text className={`m-0 text-xs ${NOTE}`}>{label}</Text>
        <Text className={`mt-1 mb-0 text-lg leading-6 font-semibold break-words ${FOREGROUND}`}>{value}</Text>
        {note && <Text className={`mt-1 mb-0 text-xs leading-[18px] ${NOTE}`}>{note}</Text>}
      </Column>
    ))}
  </Row>
)

export const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <Section className="pt-9">
    <Heading as="h2" className={`mt-0 mb-3 text-sm font-semibold ${FOREGROUND}`}>
      {title}
    </Heading>
    {children}
  </Section>
)

type ItemProps = { title: ReactNode; note?: ReactNode; value?: string; valueNote?: string }

/** One line of a list, with a number at its end */
export const Item = ({ title, note, value, valueNote }: ItemProps) => (
  <Row className={`table-fixed border-0 border-t ${BORDER}`}>
    <Column className="py-3 align-top">
      <Text className={`m-0 text-sm leading-5 font-medium break-words ${FOREGROUND}`}>{title}</Text>
      {note && <Text className={`mt-1 mb-0 text-xs leading-[18px] break-words ${NOTE}`}>{note}</Text>}
    </Column>
    {value && (
      <Column className={`py-3 pl-4 text-right align-top ${valueNote ? 'w-[34%]' : 'w-16'}`}>
        <Text className={`m-0 text-sm leading-5 font-semibold ${FOREGROUND}`}>{value}</Text>
        {valueNote && <Text className={`mt-1 mb-0 text-xs leading-[18px] ${NOTE}`}>{valueNote}</Text>}
      </Column>
    )}
  </Row>
)

/** Facts with their names in front */
export const Facts = ({ facts }: { facts: { label: string; value: ReactNode }[] }) => (
  <Section className={`mt-7 border-0 border-b ${BORDER}`}>
    {facts.map(({ label, value }) => (
      <Row key={label} className={`table-fixed border-0 border-t ${BORDER}`}>
        <Column className={`w-[110px] py-2.5 align-top text-xs leading-5 ${NOTE}`}>{label}</Column>
        <Column className={`py-2.5 pl-3 align-top text-sm leading-5 break-words ${FOREGROUND}`}>
          {value}
        </Column>
      </Row>
    ))}
  </Section>
)

import type { StackFrame } from '@vittas/contracts'
import { Column, Row } from 'react-email'
import { BODY, BORDER, FOREGROUND, NOTE } from './theme'

/** Where the error was thrown first, then who called it. The line to open in an editor stands out. */
export const Stack = ({ frames }: { frames: StackFrame[] }) => (
  <>
    {frames.map(({ fn, file, line }, index) => (
      <Row
        // Code that calls itself is in the stack several times
        key={index}
        className={`table-fixed border-0 border-b ${BORDER} ${index === 0 ? 'bg-muted dark:bg-dark-muted' : ''}`}
      >
        <Column
          className={`border-0 border-l-2 border-solid px-3 py-2 text-xs leading-[18px] break-words ${BODY} ${index === 0 ? 'border-critical dark:border-dark-critical' : 'border-transparent'}`}
        >
          <span className={`font-semibold ${FOREGROUND}`}>{fn}</span>
          <br />
          <span className={NOTE}>
            {file}:{line}
          </span>
        </Column>
      </Row>
    ))}
  </>
)

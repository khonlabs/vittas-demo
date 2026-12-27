import { draw } from './draw'

/* Buttons, menus and states, which mean the same in any app. */

export const OkIcon = draw({
  line: 'M1.75 1.75h12.5v12.5H1.75zM4.5 8.25L7 10.75l4.75-5.25',
  tone: 'M1.75 1.75h12.5v12.5H1.75z',
})
export const WarningIcon = draw({
  line: 'M8 2l6.5 12.25h-13z',
  solid: 'M7.25 6.5h1.5v3.75h-1.5zM7.25 11.25h1.5v1.5h-1.5z',
  tone: 'M8 2l6.5 12.25h-13z',
})
export const InfoIcon = draw({
  line: 'M1.75 1.75h12.5v12.5H1.75z',
  solid: 'M7 4h2v1.75H7zM7 7.25h2V12H7z',
  tone: 'M1.75 1.75h12.5v12.5H1.75z',
})
export const LockIcon = draw({
  line: 'M4.75 7V3.5l1.75-1.75h3L11.25 3.5V7',
  solid: 'M2 7h12v8H2zM7.25 9.5v3h1.5v-3z',
})
export const BrokenLinkIcon = draw({
  line: 'M6 4.75H1.75v6.5H6M10 4.75h4.25v6.5H10M8 1v2.5M8 12.5V15M4.5 1.25L6 3M11.5 1.25L10 3M4.5 14.75L6 13M11.5 14.75L10 13',
})
export const ClockIcon = draw({
  line: 'M1.75 1.75h12.5v12.5H1.75zM8 4.25v4.5h3.25',
  tone: 'M1.75 1.75h12.5v12.5H1.75z',
})
export const LightIcon = draw({
  solid: 'M5 5h6v6H5z',
  line: 'M8 .5v2.75M8 12.75v2.75M.5 8h2.75M12.75 8h2.75M2.5 2.5l1.75 1.75M11.75 11.75l1.75 1.75M2.5 13.5l1.75-1.75M11.75 4.25l1.75-1.75',
})
export const DarkIcon = draw({
  solid: 'M7.25 1L6 4l.75 3.5 2.75 2L15 9.25l-2 3.5L9.25 15h-4L2 12.75.75 9V6l2-3.5z',
})
export const SystemIcon = draw({
  line: 'M1.75 2.25h12.5v8.5H1.75z',
  solid: 'M7 11.5h2V13h2.5v1.5h-7V13H7z',
  tone: 'M1.75 2.25h12.5v8.5H1.75z',
})

export const SearchIcon = draw({
  line: 'M4.75 1.75h4l2.75 2.75v4L8.75 11.25h-4L2 8.5v-4zM10 9.75l4.75 4.75',
  tone: 'M4.75 1.75h4l2.75 2.75v4L8.75 11.25h-4L2 8.5v-4z',
})
export const NoMatchIcon = draw({
  line: 'M4.75 1.75h4l2.75 2.75v4L8.75 11.25h-4L2 8.5v-4zM10 9.75l4.75 4.75M5 4.75L8.5 8.25M8.5 4.75L5 8.25',
})
export const CloseIcon = draw({ line: 'M3 3l10 10M13 3L3 13' })
export const PlusIcon = draw({ line: 'M8 2v12M2 8h12' })
export const MinusIcon = draw({ line: 'M2 8h12' })
export const CheckIcon = draw({ line: 'M2 8.5l4 4L14 3.75' })
export const CopyIcon = draw({
  line: 'M5.75 5.75h8.5v8.5h-8.5zM10.25 3.5V1.75h-8.5v8.5H3.5',
  tone: 'M5.75 5.75h8.5v8.5h-8.5z',
})
export const EditIcon = draw({
  line: 'M2 14l.75-3.75L10.5 2.5l3 3-7.75 7.75z',
  solid: 'M9 2.75L10.5 1.25 14.75 5.5l-1.5 1.5z',
  tone: 'M2 14l.75-3.75L10.5 2.5l3 3-7.75 7.75z',
})
export const DeleteIcon = draw({
  line: 'M1.25 3.75h13.5M5.75 3.5V1.75h4.5V3.5M3.25 4v10.25h9.5V4M6.5 6.75v4.75M9.5 6.75v4.75',
  tone: 'M3.25 4h9.5v10.25h-9.5z',
})
export const SendIcon = draw({ solid: 'M.75 1.5L15.5 8H4.5z', tone: 'M.75 14.5L15.5 8H4.5z' })
/** Do it again, or bring something back. */
export const AgainIcon = draw({
  line: 'M2.25 1.25V5.5H6.5M2.5 5.25L5.25 2.5h5.25l3.25 3.25v4.5L10.5 13.5h-5L2.5 10.5',
})
export const IgnoreIcon = draw({
  line: 'M1 8l3.5-4.25h7L15 8l-3.5 4.25h-7zM2.5 14.5l11-13',
  tone: 'M1 8l3.5-4.25h7L15 8l-3.5 4.25h-7z',
})
export const SignOutIcon = draw({
  line: 'M6.5 1.75H1.75v12.5H6.5M6 8h7.75M10.5 4.25L14.25 8l-3.75 3.75',
  tone: 'M1.75 1.75H6.5v12.5H1.75z',
})
export const OpenOutsideIcon = draw({
  line: 'M6.5 2.75H1.75v11.5h11.5V9.5M9.5 1.75h4.75V6.5M14 2L7.25 8.75',
})
/** Makes a small view of something the whole page. */
export const ExpandIcon = draw({
  line: 'M9.5 1.75h4.75V6.5M14 2L9.25 6.75M6.5 14.25H1.75V9.5M2 14l4.75-4.75',
})
export const PlayIcon = draw({ solid: 'M3.5 1.5L14 8 3.5 14.5z' })
export const PauseIcon = draw({ solid: 'M3 2h3.5v12H3zM9.5 2H13v12H9.5z' })
/** Shows all of it again after zooming in. */
export const FitIcon = draw({
  line: 'M1.75 5V1.75H5M11 1.75h3.25V5M14.25 11v3.25H11M5 14.25H1.75V11',
  tone: 'M5 5h6v6H5z',
})
export const ChartIcon = draw({
  line: 'M1.75 1v13.25H15',
  solid: 'M4.5 9.5h2v2h-2zM7 5.5h2v2H7zM12 2.5h2v2h-2z',
  tone: 'M10 8h2v2h-2zM8 10h2v2H8z',
})
export const TableIcon = draw({
  line: 'M1.75 2.25h12.5v11.5H1.75zM1.75 6h12.5M6.5 6v7.75',
  tone: 'M1.75 2.25h12.5V6H1.75z',
})

/** A few big parts. */
export const NormalViewIcon = draw({
  line: 'M1.75 1.75h12.5v12.5H1.75z',
  solid: 'M4 4h8v3.5H4z',
  tone: 'M4 9h8v3H4z',
})
/** Many small parts. */
export const AdvancedViewIcon = draw({
  line: 'M1.75 1.75h12.5v12.5H1.75z',
  solid: 'M4 4h2v2H4zM7 4h2v2H7zM10 4h2v2h-2zM4 10h2v2H4zM10 10h2v2h-2z',
  tone: 'M4 7h2v2H4zM7 7h2v2H7zM10 7h2v2h-2zM7 10h2v2H7z',
})

export const ArrowRightIcon = draw({ line: 'M1.5 8h12M9 3.25L13.75 8 9 12.75' })
export const ArrowUpIcon = draw({ line: 'M8 14.5v-12M3.25 7L8 2.25 12.75 7' })
export const ArrowDownIcon = draw({ line: 'M8 1.5v12M3.25 9L8 13.75 12.75 9' })
export const ChevronLeftIcon = draw({ line: 'M10.25 3.25L5.5 8l4.75 4.75' })
export const ChevronRightIcon = draw({ line: 'M5.75 3.25L10.5 8l-4.75 4.75' })
export const ChevronUpIcon = draw({ line: 'M3.25 10.25L8 5.5l4.75 4.75' })
export const ChevronDownIcon = draw({ line: 'M3.25 5.75L8 10.5l4.75-4.75' })
export const ChevronsIcon = draw({ line: 'M4.25 6L8 2.25 11.75 6M4.25 10L8 13.75 11.75 10' })
/** Goes to what was typed. */
export const EnterIcon = draw({ line: 'M13.75 2.5v6.25H3M6.5 5L2.75 8.75l3.75 3.75' })
export const MoreIcon = draw({ solid: 'M2 7h2v2H2zM7 7h2v2H7zM12 7h2v2h-2z' })
export const MenuIcon = draw({ line: 'M1.5 3.5h13M1.5 8h13M1.5 12.5h13' })
/** Gives something to someone else. */
export const ShareIcon = draw({ line: 'M4.5 7.25H1.75v7h12.5v-7H11.5M8 10.5V2M4.75 5L8 1.75 11.25 5' })
export const LinkIcon = draw({ line: 'M6.5 4.25H1.75v7.5H6.5M9.5 4.25h4.75v7.5H9.5M4.75 8h6.5' })

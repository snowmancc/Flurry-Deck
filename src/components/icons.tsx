/** The few small drawings the interface uses; all take the text colour. */
import type { SVGProps } from "react";

function Svg(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    />
  );
}

export const IconTerminal = () => (
  <Svg>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
    <path d="M4.5 6.25 6.75 8 4.5 9.75M8.25 10h3" />
  </Svg>
);

export const IconFolder = () => (
  <Svg>
    <path d="M1.75 4.5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.5 1.75h5.4a1.5 1.5 0 0 1 1.5 1.5v5.25a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5Z" />
  </Svg>
);

export const IconFile = () => (
  <Svg>
    <path d="M4.25 1.75h4.5l3 3v8a1.5 1.5 0 0 1-1.5 1.5h-6a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5Z" />
    <path d="M8.75 1.75v3h3" />
  </Svg>
);

export const IconBoard = () => (
  <Svg>
    <rect x="1.75" y="2.75" width="12.5" height="9" rx="1.5" />
    <path d="M4.5 9.25c1.2-2.6 2.3-2.6 3.3-.6s1.9 1.2 3.7-2.4M6 14.25h4" />
  </Svg>
);

export const IconWindows = () => (
  <Svg>
    <rect x="1.75" y="2.25" width="8.5" height="6.5" rx="1.25" />
    <rect x="5.75" y="7.25" width="8.5" height="6.5" rx="1.25" />
  </Svg>
);

/** A page with a line added and a line taken away. */
export const IconChanges = () => (
  <Svg>
    <path d="M4.25 1.75h4.5l3 3v8a1.5 1.5 0 0 1-1.5 1.5h-6a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5Z" />
    <path d="M7.5 5.25v3.5M5.75 7h3.5M5.75 11h3.5" />
  </Svg>
);

/** Out to the full view: a corner with an arrow leaving it. */
export const IconExpand = () => (
  <Svg width="12" height="12">
    <path d="M9 3h4v4M13 3 8 8M6.5 4H3v9h9V9.5" />
  </Svg>
);

export const IconClose = () => (
  <Svg width="12" height="12">
    <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />
  </Svg>
);

export const IconChevron = ({ open }: { open: boolean }) => (
  <Svg width="12" height="12" style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform 120ms" }}>
    <path d="M6 3.5 10.5 8 6 12.5" />
  </Svg>
);

export const IconPlus = () => (
  <Svg width="14" height="14">
    <path d="M8 3v10M3 8h10" />
  </Svg>
);

export const IconMore = () => (
  <Svg width="14" height="14">
    <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.2" />
  </Svg>
);

export const IconSwitch = () => (
  <Svg width="12" height="12">
    <path d="M4.5 6.25 8 2.75l3.5 3.5M4.5 9.75 8 13.25l3.5-3.5" />
  </Svg>
);

/** An area divided into cells. */
export const IconSplit = () => (
  <Svg width="14" height="14">
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M8 2.5v11M8 8h6" />
  </Svg>
);

/** Something said, with lines in it: the system prompts. */
export const IconPrompt = () => (
  <Svg width="15" height="15">
    <path d="M3.25 2.25h9.5a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H7.5l-3.25 2.75v-2.75h-1a1.5 1.5 0 0 1-1.5-1.5v-6a1.5 1.5 0 0 1 1.5-1.5Z" />
    <path d="M4.75 5.5h6.5M4.75 8h4" />
  </Svg>
);

/** A keyboard: the shortcuts. */
export const IconKeyboard = () => (
  <Svg width="15" height="15">
    <rect x="1.25" y="3.75" width="13.5" height="8.5" rx="1.5" />
    <path d="M4 6.5h.01M6.67 6.5h.01M9.33 6.5h.01M12 6.5h.01M5 9.5h6" strokeWidth="1.6" />
  </Svg>
);

export function KindIcon({ kind }: { kind: string }) {
  if (kind === "directory") return <IconFolder />;
  if (kind === "whiteboard") return <IconBoard />;
  if (kind === "windows") return <IconWindows />;
  if (kind === "split") return <IconSplit />;
  if (kind === "changes") return <IconChanges />;
  return <IconTerminal />;
}

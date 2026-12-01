import type { ReactNode, SVGProps } from 'react';

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  size?: number;
}

function Svg({ size = 18, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const PlusIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);

export const PlayIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M7 4.5 19 12 7 19.5z" fill="currentColor" stroke="none" />
  </Svg>
);

export const PauseIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="6.5" y="4.5" width="3.6" height="15" rx="1.2" fill="currentColor" stroke="none" />
    <rect x="13.9" y="4.5" width="3.6" height="15" rx="1.2" fill="currentColor" stroke="none" />
  </Svg>
);

export const StopIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor" stroke="none" />
  </Svg>
);

export const CloseIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
);

export const CloseCircleIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6" />
  </Svg>
);

export const GearIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="3.1" />
    <path d="M12 3.4v2.2M12 18.4v2.2M4.8 7.8l1.9 1.1M17.3 15.1l1.9 1.1M4.8 16.2l1.9-1.1M17.3 8.9l1.9-1.1" />
  </Svg>
);

export const ClockIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="8.2" />
    <path d="M12 7.6V12l3.1 1.9" />
  </Svg>
);

export const FastForwardIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M4 5.5 12 12l-8 6.5z" fill="currentColor" stroke="none" />
    <path d="M13 5.5 21 12l-8 6.5z" fill="currentColor" stroke="none" />
  </Svg>
);

export const YouTubeIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="2.4" y="5.6" width="19.2" height="12.8" rx="3.6" fill="currentColor" stroke="none" />
    <path d="M10.2 9.2 15.2 12l-5 2.8z" fill="#0a0f20" stroke="none" />
  </Svg>
);

export const VideoIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="2.6" y="5.2" width="13" height="13.6" rx="2.4" />
    <path d="M15.6 10.4 21.4 7v10l-5.8-3.4z" />
  </Svg>
);

export const TorrentIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="8.6" />
    <path d="M12 7.4v7.2M9.2 12l2.8 2.8 2.8-2.8" />
  </Svg>
);

export const DownloadIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 3.6v10.2M8 10.2l4 4 4-4" />
    <path d="M4.8 18.4h14.4" />
  </Svg>
);

export const LinkIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M10.4 13.6a3.4 3.4 0 0 0 4.8 0l2.4-2.4a3.4 3.4 0 0 0-4.8-4.8L11.4 7.8" />
    <path d="M13.6 10.4a3.4 3.4 0 0 0-4.8 0l-2.4 2.4a3.4 3.4 0 0 0 4.8 4.8l1.4-1.4" />
  </Svg>
);

export const FolderIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M3.4 7.2a2 2 0 0 1 2-2h3.3l1.8 2.2h7.9a2 2 0 0 1 2 2v7.4a2 2 0 0 1-2 2H5.4a2 2 0 0 1-2-2z" />
  </Svg>
);

export const FileIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M14 3.6H7.4a2 2 0 0 0-2 2v12.8a2 2 0 0 0 2 2h9.2a2 2 0 0 0 2-2V8.4z" />
    <path d="M14 3.6v4.8h4.6" />
  </Svg>
);

export const CheckIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M5 12.6l4.4 4.4L19 7.4" />
  </Svg>
);

export const CheckCircleIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="8.3" />
    <path d="M8.2 12.3l2.6 2.6 4.9-5.1" />
  </Svg>
);

export const MusicIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M9.4 17.6V6.4l8-1.6v10.4" />
    <circle cx="7.2" cy="17.8" r="2.4" />
    <circle cx="15.2" cy="16.4" r="2.4" />
  </Svg>
);

export const FilmIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="3.4" y="4.8" width="17.2" height="14.4" rx="2.4" />
    <path d="M8.4 4.8v14.4M15.6 4.8v14.4M3.4 12h17.2" />
  </Svg>
);

export const ChipIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="6.4" y="6.4" width="11.2" height="11.2" rx="2.2" />
    <path d="M9.6 3.6v2.4M14.4 3.6v2.4M9.6 18v2.4M14.4 18v2.4M3.6 9.6h2.4M3.6 14.4h2.4M18 9.6h2.4M18 14.4h2.4" />
  </Svg>
);

export const DocIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M14 3.6H7.4a2 2 0 0 0-2 2v12.8a2 2 0 0 0 2 2h9.2a2 2 0 0 0 2-2V8.4z" />
    <path d="M14 3.6v4.8h4.6M8.6 12.4h6.8M8.6 15.8h4.8" />
  </Svg>
);

export const ArchiveIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="3.6" y="4.6" width="16.8" height="5" rx="1.6" />
    <path d="M5.2 9.6v8a1.8 1.8 0 0 0 1.8 1.8h10a1.8 1.8 0 0 0 1.8-1.8v-8" />
    <path d="M10.2 13h3.6" />
  </Svg>
);

export const DotIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="4.2" fill="currentColor" stroke="none" />
  </Svg>
);

export const SearchIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="11" cy="11" r="6.4" />
    <path d="M15.8 15.8 20.4 20.4" />
  </Svg>
);

export const MinimizeIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M5 12h14" />
  </Svg>
);

export const TrayIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 3.6v7.6" />
    <path d="M9 8.9l3 3 3-3" />
    <path d="M4.6 14.4v3.4a1.4 1.4 0 0 0 1.4 1.4h12a1.4 1.4 0 0 0 1.4-1.4v-3.4" />
  </Svg>
);

export const RefreshIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M19.2 12a7.2 7.2 0 1 1-2.4-5.35" />
    <path d="M19.6 4.4v4h-4" />
  </Svg>
);

export const GlobeIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="8.2" />
    <path d="M3.8 12h16.4M12 3.8c2.2 2.3 3.2 5.1 3.2 8.2s-1 5.9-3.2 8.2c-2.2-2.3-3.2-5.1-3.2-8.2S9.8 6.1 12 3.8z" />
  </Svg>
);

export const TargetIcon = (props: IconProps) => (
  <Svg {...props}>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3.4" />
  </Svg>
);

export const ChevronRightIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M9.6 6.4 15.2 12l-5.6 5.6" />
  </Svg>
);

export const SparkIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 3.6l1.9 5 5 1.9-5 1.9-1.9 5-1.9-5-5-1.9 5-1.9z" />
  </Svg>
);

/** Two overlapping sheets: "copy to clipboard" actions. */
export const CopyIcon = (props: IconProps) => (
  <Svg {...props}>
    <rect x="8.4" y="8.4" width="10.4" height="10.4" rx="2" />
    <path d="M15.6 8.4V6.8A1.8 1.8 0 0 0 13.8 5H6.8A1.8 1.8 0 0 0 5 6.8v7a1.8 1.8 0 0 0 1.8 1.8h1.6" />
  </Svg>
);

/** A four-way arrow: the "drag the file out" handle. */
export const MoveIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M12 3.4v17.2M3.4 12h17.2" />
    <path d="M9.4 6.2 12 3.6l2.6 2.6M9.4 17.8 12 20.4l2.6-2.6M6.2 9.4 3.6 12l2.6 2.6M17.8 9.4 20.4 12l-2.6 2.6" />
  </Svg>
);

/** A rubbish bin: delete the selected queue. */
export const TrashIcon = (props: IconProps) => (
  <Svg {...props}>
    <path d="M4 7h16M9 7V5.4A1.4 1.4 0 0 1 10.4 4h3.2A1.4 1.4 0 0 1 15 5.4V7" />
    <path d="M6.5 7l.8 12.2A1.8 1.8 0 0 0 9.1 21h5.8a1.8 1.8 0 0 0 1.8-1.8L17.5 7" />
    <path d="M10 11v6M14 11v6" />
  </Svg>
);


import type { ButtonHTMLAttributes, ReactNode } from "react";

type IconProps = { className?: string };

function Svg({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={className ?? "h-5 w-5"}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export function IconPlay({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M8 5.5v13l11-6.5L8 5.5z" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconPause({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconStop({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconPrevFrame({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M6 5v14" />
      <path d="M18 6.5 9 12l9 5.5V6.5z" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconNextFrame({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M18 5v14" />
      <path d="M6 6.5 15 12 6 17.5V6.5z" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconLoop({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M17 7H8a4 4 0 0 0-4 4" />
      <path d="M7 17h9a4 4 0 0 0 4-4" />
      <path d="M15 4.5 18 7l-3 2.5" />
      <path d="M9 19.5 6 17l3-2.5" />
    </Svg>
  );
}

export function IconSplit({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 3v18" />
      <path d="M4 8h5v8H4zM15 8h5v8h-5z" />
    </Svg>
  );
}

export function IconVolume({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M4 10h3l5-4v12l-5-4H4z" fill="currentColor" stroke="none" />
      <path d="M16 9.5a3.5 3.5 0 0 1 0 5" />
      <path d="M18.5 7a6.5 6.5 0 0 1 0 10" />
    </Svg>
  );
}

export function IconMute({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M4 10h3l5-4v12l-5-4H4z" fill="currentColor" stroke="none" />
      <path d="M16 10l5 5M21 10l-5 5" />
    </Svg>
  );
}

export function IconEye({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.5" />
    </Svg>
  );
}

export function IconEyeOff({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M3 4.5 20 19" />
      <path d="M9.5 6.8A9 9 0 0 1 12 6.5c6 0 9.5 5.5 9.5 5.5a16 16 0 0 1-3.2 3.6" />
      <path d="M6.2 8.2C4 9.8 2.5 12 2.5 12S6 17.5 12 17.5a9 9 0 0 0 3.2-.6" />
    </Svg>
  );
}

export function IconFullscreen({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4" />
    </Svg>
  );
}

export function IconUndo({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M8 8H4v4" />
      <path d="M4.5 11A8 8 0 1 1 6 17.5" />
    </Svg>
  );
}

export function IconRedo({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M16 8h4v4" />
      <path d="M19.5 11A8 8 0 1 0 18 17.5" />
    </Svg>
  );
}

export function IconMore({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="6" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="18" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function TransportButton({
  title,
  pressed,
  children,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  title: string;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text)] hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:text-[var(--disabled)] ${
        pressed ? "bg-[var(--surface-2)] ring-1 ring-[var(--border)]" : ""
      } ${className ?? ""}`}
      {...props}
    >
      {children}
    </button>
  );
}

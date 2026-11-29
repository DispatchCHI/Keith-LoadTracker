import { phoneToTelHref } from "../lib/phoneLink";

type DriverPhoneLinkProps = {
  phone: string | null | undefined;
  className?: string;
};

/** Plain tel: link. No click handler, so the browser / click-to-dial extension can handle it. */
export function DriverPhoneLink({ phone, className }: DriverPhoneLinkProps) {
  const text = typeof phone === "string" ? phone.trim() : "";
  if (!text) return null;
  const href = phoneToTelHref(text);
  const classes = ["drv-phone-link", className].filter(Boolean).join(" ");
  if (!href) return <span className={classes}>{text}</span>;
  return (
    <a className={classes} href={href}>
      {text}
    </a>
  );
}

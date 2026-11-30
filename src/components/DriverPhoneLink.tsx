import { useLayoutEffect, useRef } from "react";
import { phoneToTelHref } from "../lib/phoneLink";
import { attachClosedPhoneShadow } from "../lib/phoneLinkShadow";

type DriverPhoneLinkProps = {
  phone: string | null | undefined;
  className?: string;
};

/**
 * Plain tel: link kept inside a closed shadow root so RingCentral's
 * click-to-dial content script cannot wrap or intercept it.
 * No click handler / preventDefault — the inner <a href="tel:"> is what dials.
 */
export function DriverPhoneLink({ phone, className }: DriverPhoneLinkProps) {
  const text = typeof phone === "string" ? phone.trim() : "";
  const href = phoneToTelHref(text);
  const hostRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !text) return;
    attachClosedPhoneShadow(host, text, href);
  }, [text, href]);

  if (!text) return null;
  const classes = ["drv-phone-link", className].filter(Boolean).join(" ");
  return <span ref={hostRef} className={classes} title={text} />;
}

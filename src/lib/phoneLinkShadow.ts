/**
 * Hide click-to-dial numbers from RingCentral's C2D injector
 * (https://github.com/ringcentral/ringcentral-c2d).
 *
 * That library's default matcher (processNode / extractTelLinkNumber) walks
 * the document with TreeWalker and treats both text-node phone patterns and
 * <a href="tel:|callto:|sms:"> as targets. WrapperObserver then wraps matches
 * or binds a click handler onto the anchor. defaultExclusions only skip
 * hidden nodes, form fields, script/style, and contenteditable — there is no
 * ignore class. TreeWalker / querySelector do not enter a closed shadow root,
 * so the visible number and the tel: href live only inside one.
 */
const SHADOW_CSS = `
:host { display: inline; }
a, span { color: inherit; font: inherit; letter-spacing: inherit; white-space: inherit; }
a { text-decoration: none; cursor: pointer; }
a:hover, a:focus-visible { text-decoration: underline; }
`;

const roots = new WeakMap<HTMLElement, ShadowRoot>();

export function attachClosedPhoneShadow(
  host: HTMLElement,
  text: string,
  href: string | null,
): ShadowRoot {
  let root = roots.get(host);
  if (!root) {
    root = host.attachShadow({ mode: "closed" });
    roots.set(host, root);
    const style = document.createElement("style");
    style.textContent = SHADOW_CSS;
    root.appendChild(style);
  }

  const existing = root.querySelector("[data-drv-phone]");
  if (href) {
    const anchor = existing instanceof HTMLAnchorElement ? existing : document.createElement("a");
    anchor.dataset.drvPhone = "";
    anchor.href = href;
    anchor.textContent = text;
    if (existing && existing !== anchor) existing.replaceWith(anchor);
    else if (!existing) root.appendChild(anchor);
  } else {
    const span =
      existing instanceof HTMLSpanElement && !(existing instanceof HTMLAnchorElement)
        ? existing
        : document.createElement("span");
    span.dataset.drvPhone = "";
    span.textContent = text;
    if (existing && existing !== span) existing.replaceWith(span);
    else if (!existing) root.appendChild(span);
  }
  return root;
}

/** True when the light DOM still exposes a number or tel: href the C2D scanner can see. */
export function lightDomExposesPhone(host: HTMLElement, text: string, href: string | null): boolean {
  const lightText = host.textContent ?? "";
  if (text && lightText.includes(text)) return true;
  const lightHref = host.getAttribute("href") ?? "";
  if (href && lightHref === href) return true;
  if (/^tel:/i.test(lightHref) || /^callto:/i.test(lightHref)) return true;
  return false;
}

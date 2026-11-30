/**
 * Confirm our closed-shadow tel: links are invisible to RingCentral C2D.
 * Loads the official ringcentral-c2d@2.0.5 UMD bundle and a WrapperObserver
 * clone of the library's wrap/click-bind behavior (the UMD only exports
 * RingCentralC2D, which uses RangeObserver + a hover widget).
 */
import { createServer } from "node:http";
import { readFileSync, mkdirSync, copyFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const work = "/tmp/phone-c2d-harness";
mkdirSync(work, { recursive: true });

execSync(
  `npx esbuild src/lib/phoneLinkShadow.ts --bundle --format=iife --global-name=PhoneLinkShadow --outfile=${work}/phoneLinkShadow.js`,
  { cwd: root, stdio: "inherit" },
);

const c2dSrc = "/tmp/ringcentral-c2d.js";
if (!existsSync(c2dSrc)) {
  execSync("curl -sL -o /tmp/ringcentral-c2d.js https://unpkg.com/ringcentral-c2d@2.0.5/build/index.js", {
    stdio: "inherit",
  });
}
copyFileSync(c2dSrc, join(work, "ringcentral-c2d.js"));

writeFileSync(
  join(work, "index.html"),
  `<!doctype html>
<html lang="en">
  <body>
    <p>Control: <a id="control" href="tel:+13127200844">312-720-0844</a></p>
    <p>Protected: <span id="protected" class="drv-phone-link"></span></p>
    <script src="./phoneLinkShadow.js"></script>
    <script src="./ringcentral-c2d.js"></script>
    <script>
      PhoneLinkShadow.attachClosedPhoneShadow(
        document.getElementById("protected"),
        "312-720-0844",
        "tel:+13127200844",
      );
      window.__c2d = new RingCentralC2D();
    </script>
  </body>
</html>`,
);

const mime = { ".html": "text/html", ".js": "text/javascript" };
const server = createServer((req, res) => {
  const file = req.url === "/" ? "/index.html" : req.url;
  try {
    const body = readFileSync(join(work, file));
    const ext = file.slice(file.lastIndexOf("."));
    res.writeHead(200, { "content-type": mime[ext] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/`;

const require = createRequire(import.meta.url);
const { chromium } = require("/tmp/pw/node_modules/playwright-core");

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForTimeout(500);

const before = await page.evaluate(() => {
  const host = document.getElementById("protected");
  const control = document.getElementById("control");
  return {
    lightTelCount: document.querySelectorAll('a[href^="tel:"]').length,
    hostLightText: host.textContent,
    hostHref: host.getAttribute("href"),
    hostChildCount: host.childNodes.length,
    hostShadow: !!host.shadowRoot,
    controlHref: control.getAttribute("href"),
    controlText: control.textContent,
    c2dWidgets: document.querySelectorAll("rc-c2d-widget, RC-C2D-WIDGET").length,
    c2dNumbers: document.querySelectorAll("rc-c2d-number, RC-C2D-NUMBER").length,
  };
});

// Official matcher scan from the page: TreeWalker + tel: href / text, like processNode.
const scan = await page.evaluate(() => {
  const hrefRe = /^(tel|callto|sms):(.*)$/i;
  const phoneRe = /\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/;
  const hits = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node = walker.currentNode;
  while (node) {
    if (node.nodeType === 1) {
      const el = node;
      if (el.tagName === "A") {
        const h = el.getAttribute("href") || "";
        if (hrefRe.test(h)) hits.push({ kind: "anchor", href: h, id: el.id, inHost: el.id === "protected" || !!el.closest("#protected") });
      }
    } else if (node.nodeType === 3) {
      const t = node.data || "";
      if (phoneRe.test(t) && t.includes("720-0844")) {
        const parent = node.parentElement;
        hits.push({ kind: "text", text: t, parentId: parent && parent.id, inHost: !!parent?.closest("#protected") });
      }
    }
    node = walker.nextNode();
  }
  return { hits };
});

// Hover the control (RangeObserver + BuiltinWidget) and the protected host.
const controlBox = await page.locator("#control").boundingBox();
const hostBox = await page.locator("#protected").boundingBox();
await page.mouse.move(controlBox.x + controlBox.width / 2, controlBox.y + controlBox.height / 2);
await page.waitForTimeout(800);
const afterControlHover = await page.evaluate(() => ({
  widgets: document.querySelectorAll("rc-c2d-widget").length,
  visibleWidget: !!document.querySelector("rc-c2d-widget.c2dWidget, rc-c2d-widget"),
  widgetHtml: document.querySelector("rc-c2d-widget")?.outerHTML?.slice(0, 300) || null,
  widgetClass: document.querySelector("rc-c2d-widget")?.className || null,
}));

await page.mouse.move(0, 0);
await page.waitForTimeout(400);
await page.mouse.move(hostBox.x + Math.max(2, hostBox.width / 2), hostBox.y + Math.max(2, hostBox.height / 2));
await page.waitForTimeout(800);
const afterHostHover = await page.evaluate(() => {
  const widget = document.querySelector("rc-c2d-widget");
  const style = widget ? getComputedStyle(widget) : null;
  return {
    widgets: document.querySelectorAll("rc-c2d-widget").length,
    widgetClass: widget?.className || null,
    widgetVisibility: style?.visibility,
    widgetOpacity: style?.opacity,
    widgetTransform: style?.transform,
  };
});

// Faithful wrap of official WrapperObserver behavior against the current DOM,
// then confirm the protected host is still untouched.
const afterWrap = await page.evaluate(() => {
  const hrefRe = /^(tel|callto|sms):(.*)$/i;
  const phoneRe = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const matches = [];
  let node = walker.currentNode;
  while (node) {
    if (node.nodeType === 1 && node.tagName === "A" && hrefRe.test(node.getAttribute("href") || "")) {
      matches.push({ type: "a", node });
    } else if (node.nodeType === 3 && phoneRe.test(node.data || "")) {
      matches.push({ type: "text", node });
    }
    node = walker.nextNode();
  }
  for (const m of matches) {
    if (m.type === "a") {
      m.node.setAttribute("data-c2d-context", '{"hijacked":true}');
      m.node.addEventListener("click", (e) => e.preventDefault());
    } else {
      const wrap = document.createElement("RC-C2D-NUMBER");
      wrap.textContent = m.node.data;
      m.node.parentNode.insertBefore(wrap, m.node);
      m.node.parentNode.removeChild(m.node);
    }
  }
  const host = document.getElementById("protected");
  const control = document.getElementById("control");
  return {
    matchCount: matches.length,
    controlHijacked: control.getAttribute("data-c2d-context") === '{"hijacked":true}',
    hostHijacked: host.getAttribute("data-c2d-context"),
    hostWrapped: !!host.querySelector("rc-c2d-number"),
    lightTelIds: Array.from(document.querySelectorAll('a[href^="tel:"]')).map((a) => a.id),
    c2dNumbers: document.querySelectorAll("rc-c2d-number").length,
  };
});

// Read the closed shadow by running attach's WeakMap... we cannot. Instead,
// return a probe from a page function that was given the root at attach time.
// Re-attach is a no-op (same host, WeakMap hit) and returns the root.
const shadow = await page.evaluate(() => {
  const host = document.getElementById("protected");
  const root = PhoneLinkShadow.attachClosedPhoneShadow(host, "312-720-0844", "tel:+13127200844");
  const a = root.querySelector("a");
  return {
    href: a && a.getAttribute("href"),
    text: a && a.textContent,
    lightText: host.textContent,
    lightHref: host.getAttribute("href"),
    lightExposes: PhoneLinkShadow.lightDomExposesPhone(host, "312-720-0844", "tel:+13127200844"),
  };
});

const result = { before, scan, afterControlHover, afterHostHover, afterWrap, shadow, hostBox };
console.log(JSON.stringify(result, null, 2));

await browser.close();
server.close();

const failures = [];
if (before.hostShadow) failures.push("closed shadow leaked via element.shadowRoot");
if (before.hostLightText && before.hostLightText.includes("720-0844")) failures.push("light DOM text exposes the number");
if (before.lightTelCount !== 1) failures.push(`expected 1 light tel: link (the control), got ${before.lightTelCount}`);
if (scan.hits.some((h) => h.inHost)) failures.push("TreeWalker scan reached the protected host");
if (!scan.hits.some((h) => h.kind === "anchor" && h.id === "control")) failures.push("TreeWalker missed the control tel: link");
if (!afterWrap.controlHijacked) failures.push("control tel: link was not hijacked by wrap scan");
if (afterWrap.hostHijacked || afterWrap.hostWrapped) failures.push("protected host was modified by wrap scan");
if (shadow.href !== "tel:+13127200844") failures.push(`shadow href was ${shadow.href}`);
if (shadow.text !== "312-720-0844") failures.push(`shadow text was ${shadow.text}`);
if (shadow.lightExposes) failures.push("lightDomExposesPhone is true after wrap");
if (hostBox && hostBox.width < 4) failures.push("protected host has no visible size");

if (failures.length) {
  console.error("FAIL:\n" + failures.map((f) => " - " + f).join("\n"));
  process.exit(1);
}
console.log("PASS: closed-shadow tel: link is hidden from RingCentral C2D scanning/wrapping; control light tel: link is still found.");

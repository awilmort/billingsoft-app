/**
 * Maps DGII's certification portal (ecf.dgii.gov.do/certecf/portalcertificacion) for the automated
 * certification: signs in and saves, scrubbed, the pages and forms an Organization sees. Read-only
 * (GETs only, never a link that signs out or submits). The password is read from PORTAL_PASSWORD and
 * is never printed or saved; saved pages have input values, tokens and RNC-like numbers removed.
 *
 *   PORTAL_PASSWORD='...' npm run dgii:portal-probe --workspace=@billingsoft/backend -- <rnc> <outDir>
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const BASE = 'https://ecf.dgii.gov.do';
const ROOT = '/certecf/portalcertificacion';
const MAX_PAGES = 40;
const SKIP_LINK = /salir|logout|signout|cerrar|eliminar|borrar|delete/i;

const [rnc, outDir] = process.argv.slice(2);
const password = process.env.PORTAL_PASSWORD;
if (!rnc || !outDir || !password) {
  console.error('Usage: PORTAL_PASSWORD=... dgii-portal-probe <rnc> <outDir>');
  process.exit(1);
}

const cookies = new Map<string, string>();
const remember = (res: Response) => {
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const [name, ...value] = pair!.split('=');
    cookies.set(name!.trim(), value.join('='));
  }
};
const cookieHeader = () => [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');

async function request(url: string, init: RequestInit = {}) {
  const res = await fetch(new URL(url, BASE), {
    ...init,
    redirect: 'manual',
    headers: { ...init.headers, cookie: cookieHeader() },
  });
  remember(res);
  return res;
}

/** A GET that follows the portal's redirects (kept inside the portal). */
async function get(url: string) {
  let res = await request(url);
  for (let hops = 0; res.status >= 300 && res.status < 400 && hops < 5; hops++) {
    res = await request(res.headers.get('location')!);
  }
  return { res, html: await res.text() };
}

const scrub = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/(<input\b[^>]*?)\svalue="[^"]*"/gi, '$1 value="…"')
    .replace(/\b\d{9,11}\b/g, 'X'.repeat(9))
    .replace(new RegExp(rnc, 'g'), 'RNC');

function forms(html: string) {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].map(([, attrs, body]) => ({
    action: /action="([^"]*)"/i.exec(attrs!)?.[1],
    method: /method="([^"]*)"/i.exec(attrs!)?.[1],
    enctype: /enctype="([^"]*)"/i.exec(attrs!)?.[1],
    fields: [...body!.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)].map(([, tag, a]) => ({
      tag,
      name: /name="([^"]*)"/i.exec(a!)?.[1],
      type: /type="([^"]*)"/i.exec(a!)?.[1],
    })),
  }));
}

/** The scripts a page loads (the saved pages have them removed): the files, and the inline ones. */
function scripts(html: string) {
  const all = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  return {
    sources: all
      .map(([, attrs]) => /src="([^"]+)"/i.exec(attrs!)?.[1])
      .filter((src): src is string => !!src && src.startsWith(ROOT)),
    inline: all
      .filter(([, attrs, body]) => !/src=/i.test(attrs!) && body!.trim())
      .map(([, , body]) => body!),
  };
}

const links = (html: string) =>
  [...html.matchAll(/href="([^"#]+)"/gi)]
    .map(([, href]) => href!)
    .filter((href) => href.startsWith(ROOT) || (href.startsWith('/') && !href.startsWith('//')))
    .filter((href) => href.startsWith(ROOT) && !/\.(css|js|png|svg|ico)(\?|$)/i.test(href))
    .filter((href) => !SKIP_LINK.test(href));

async function main() {
  const login = await get(`${ROOT}/Login`);
  const token = /name="__RequestVerificationToken"[^>]*value="([^"]+)"/.exec(login.html)?.[1];
  if (!token) throw new Error('No antiforgery token on the login page.');
  const signIn = await request(`${ROOT}/Login/SignIn`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      username: rnc!,
      password: password!,
      __RequestVerificationToken: token,
    }),
  });
  console.log('Sign-in answered', signIn.status, '->', signIn.headers.get('location') ?? '(body)');
  console.log('Cookies set:', [...cookies.keys()].join(', '));

  await mkdir(outDir!, { recursive: true });
  const queue = [ROOT];
  const seen = new Set<string>();
  const summary: unknown[] = [];
  const scriptSources = new Set<string>();
  while (queue.length > 0 && seen.size < MAX_PAGES) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    const { res, html } = await get(url);
    console.log(res.status, url);
    const name = `${String(seen.size).padStart(2, '0')}-${url.replace(/[^a-z0-9]+/gi, '_').slice(-60)}.html`;
    await writeFile(path.join(outDir!, name), scrub(html));
    summary.push({ url, status: res.status, forms: forms(html) });
    const page = scripts(html);
    page.sources.forEach((src) => scriptSources.add(src));
    for (const [index, body] of page.inline.entries()) {
      await writeFile(
        path.join(outDir!, name.replace(/\.html$/, `.inline-${index + 1}.js`)),
        scrub(body),
      );
    }
    for (const href of links(html)) if (!seen.has(href)) queue.push(href);
  }
  // The page scripts are public static files; they say which endpoints each page's buttons call.
  await mkdir(path.join(outDir!, 'js'), { recursive: true });
  for (const src of scriptSources) {
    if (/\/lib\//.test(src)) continue;
    const { res, html } = await get(src);
    console.log(res.status, src);
    if (res.ok)
      await writeFile(path.join(outDir!, 'js', src.replace(/[^a-z0-9.]+/gi, '_').slice(-80)), html);
  }
  await writeFile(path.join(outDir!, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(`Saved ${seen.size} pages to ${outDir}`);
}

await main();

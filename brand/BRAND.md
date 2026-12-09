# BillingSoft — Brand

## Personality

A fiscal-compliance product: it should read as **calm, precise and trustworthy**. Forest green for
action, Deep leaf for text and dark surfaces, a soft Mist page, generous whitespace, rounded (0.75rem)
cards. In the product, color carries meaning only for status (accepted / rejected / pending), never
decoration; the marketing site may use the leaf shape and Lime as decorative accents.

## Logo — "Hoja"

A sheet of paper shaped like a leaf, with invoice lines. The source kit (every lockup and color
variant, outlined SVGs) is `billingsoft-brand-webapp/`, kept next to this repository. What the app
uses from it:

| File                                                             | Use                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `frontend/public/brand/billingsoft-logo-horizontal-color.svg`    | The logo on light backgrounds (`<Logo />`)                                           |
| `frontend/public/brand/billingsoft-logo-horizontal-reversed.svg` | On Forest or dark backgrounds (`<Logo tone="reversed"/>`, footer, Open Graph images) |
| `frontend/public/brand/billingsoft-symbol-color.svg`             | The symbol alone (`<LogoSymbol />`): the collapsed sidebar                           |
| `frontend/app/icon.svg`, `favicon.ico`, `apple-icon.png`         | Browser and home-screen icons (Next.js file conventions)                             |
| `frontend/public/icon-*.png`                                     | Web app manifest icons (`frontend/app/manifest.ts`)                                  |

Rules from the kit: clear space of ¼ of the symbol's height around the logo; the horizontal logo is
never narrower than 100px (`<Logo />` renders it 32px tall, 139px wide); never recolor, stretch,
rotate or add effects to it. The tagline _"Facturación sin complicaciones"_ is optional and not part
of the logo.

**The leaf as a motif.** The symbol's leaf — a square with its top-left and bottom-right corners
rounded — is the marketing site's decorative shape: the `leaf` utility (`border-radius: 50% 0`) for
large background shapes, and `leaf-tile` for icon tiles and step numbers. Show a leaf so one of its
rounded corners is visible; cropped to a square corner, it reads as a rendering glitch.

## Typography

**Rubik** (SIL Open Font License), loaded and self-hosted via `next/font/google`: 600 for headings,
400 for body. It has tabular figures (`tnum`), so amounts and e-NCF numbers stay aligned in invoice
tables (`tabular-nums`).

## Colors (design tokens)

Defined once in `frontend/app/globals.css`; names follow shadcn/ui conventions. Every text pairing is
checked against WCAG 2.2 AA (4.5:1 for text, 3:1 for non-text UI).

| Token                            | Hex       | Brand name | Use                                                     | Contrast                                  |
| -------------------------------- | --------- | ---------- | ------------------------------------------------------- | ----------------------------------------- |
| `background`                     | `#EFF5F0` | Mist       | Page background                                         | —                                         |
| `card`                           | `#FFFFFF` | White      | Cards, inputs, popovers                                 | —                                         |
| `foreground`                     | `#0F2A1E` | Deep leaf  | Body text and headings                                  | 13.9:1 on background                      |
| `primary`                        | `#1F6F4A` | Forest     | Buttons, active nav, focus ring                         | White on it 6.1:1; on background 5.5:1    |
| `primary-deep`                   | `#185C3D` | Forest 600 | Links, small green text                                 | 7.4:1 on background                       |
| `muted` / `secondary` / `accent` | `#E3EDE6` | —          | Muted fills, hover, icon tiles                          | —                                         |
| `muted-foreground`               | `#46604F` | Sage       | Secondary text                                          | 6.2:1 on background, 5.8:1 on muted       |
| `border`                         | `#D8E5DC` | —          | Decorative separators only                              | —                                         |
| `input`                          | `#6F8A78` | —          | Form control outlines                                   | 3.5:1 on background, 3.8:1 on card        |
| `destructive`                    | `#B42318` | —          | Errors, Rechazado                                       | White on it 6.6:1                         |
| `success`                        | `#1F7A4D` | —          | Aceptado                                                | 5.3:1 on card                             |
| `warning`                        | `#8A5A0F` | —          | En proceso, Aceptado condicional, expiring certificates | 5.9:1 on card                             |
| `inverse`                        | `#0F2A1E` | Deep leaf  | Dark surfaces: footer, marketing bands, code samples    | —                                         |
| `inverse-foreground`             | `#FFFFFF` | White      | Text on `inverse`                                       | 15.3:1 on inverse                         |
| `inverse-muted-foreground`       | `#C8D9CF` | —          | Secondary text on `inverse`                             | 10.4:1 on inverse                         |
| `highlight`                      | `#A3D65C` | Lime       | Accents on dark surfaces; decoration on light ones      | 9.0:1 on inverse; **never text on light** |

`success` is close to `primary`: a status always carries its word as well as its color (the badge),
so the two never need to be told apart by hue. The browser's theme color and the manifest use Forest
(`BRAND_COLOR` in `frontend/lib/metadata.ts`). Images that cannot read CSS (Open Graph cards) repeat
the hex values; keep them in step.

Changing a color means re-checking its row here before merging.

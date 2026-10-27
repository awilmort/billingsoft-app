# BillingSoft — Brand

## Personality

A fiscal-compliance product: it should read as **calm, precise and trustworthy**. Cool neutrals, one
deep blue for action, generous whitespace, rounded (0.75rem) cards on a soft gray page. Color carries
meaning only for status (accepted / rejected / pending), never decoration.

## Logo

No designed logo yet. Until there is one, the lockup is a white **B** on a deep-blue rounded square
plus the word **BillingSoft** (`frontend/components/brand/wordmark.tsx`, `frontend/app/icon.svg`).

## Typography

**Inter** (SIL Open Font License), loaded via `next/font/google`. Chosen for its tabular figures:
amounts and e-NCF numbers stay aligned in invoice tables (`tabular-nums`).

## Colors (design tokens)

Defined once in `frontend/app/globals.css`; names follow shadcn/ui conventions. Every text pairing is
checked against WCAG 2.2 AA (4.5:1 for text, 3:1 for non-text UI).

| Token                            | Hex       | Use                                                     | Contrast                               |
| -------------------------------- | --------- | ------------------------------------------------------- | -------------------------------------- |
| `background`                     | `#F5F7FA` | Page background                                         | —                                      |
| `card`                           | `#FFFFFF` | Cards, inputs, popovers                                 | —                                      |
| `foreground`                     | `#0F2233` | Body text (ink)                                         | 15.1:1 on background                   |
| `primary`                        | `#1D5B8C` | Buttons, active nav, focus ring                         | White on it 7.2:1; on background 6.7:1 |
| `primary-deep`                   | `#164A72` | Links, small blue text                                  | 8.7:1 on background                    |
| `muted` / `secondary` / `accent` | `#E7EDF3` | Muted fills, hover, table stripes                       | —                                      |
| `muted-foreground`               | `#4B5E70` | Secondary text                                          | 6.2:1 on background, 5.7:1 on muted    |
| `border`                         | `#E2E8EE` | Decorative separators only                              | —                                      |
| `input`                          | `#76889C` | Form control outlines                                   | 3.4:1 on background, 3.6:1 on card     |
| `destructive`                    | `#B42318` | Errors, Rechazado                                       | White on it 6.6:1                      |
| `success`                        | `#1F7A4D` | Aceptado                                                | 5.3:1 on card                          |
| `warning`                        | `#8A5A0F` | En proceso, Aceptado condicional, expiring certificates | 5.9:1 on card                          |

Changing a color means re-checking its row here before merging.

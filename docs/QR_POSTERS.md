# Branded QR posters

Owners and managers with the QR management permission can create print-ready posters under **QR codes** in the admin portal. The result is a PDF with the restaurant name, an optional logo, two brand colours, a heading and instructions.

## Where codes lead

- A code opens the restaurant's public page (`/r/<slug>`) or one table (`/r/<slug>/table/<token>`). The server builds both from the signed-in restaurant and the table's stored token.
- A design cannot contain a link. `POST /api/tables/qr-posters` refuses unknown fields and only accepts a table ID of the same restaurant.
- Changing the design never changes a table's token, so posters that are already printed keep working. Regenerating or revoking a table's QR code still makes its printed posters invalid.
- Revoked and inactive tables are left out of "every active table".

## Design rules

- Layouts: A4 poster, A5 poster, and four cards per A4 page with cut marks.
- Codes are always dark on white with a full quiet zone, drawn as shapes so they stay sharp. Logos and colours never touch them.
- Text on a brand colour is black or white, whichever is easier to read. Long text is made smaller instead of cut off.
- Logos: PNG, JPEG or WebP, up to 2 MB, 64 to 4000 pixels per side, and at most 6 times longer than wide. The server checks the file itself, not its name.
- The PDF uses Helvetica, so text must use Latin letters. A restaurant whose name uses another script can enter a Latin spelling as the name on the poster.
- Designs and logos are not stored.

Print one copy and scan it before printing the rest.

# Menu images

Owners and managers add a picture to a dish in **Admin → Menu items**, by uploading a file or pasting an `https` link.

## Formats and limits

| Rule | Value |
| --- | --- |
| Formats | JPEG, PNG, WebP, recognised by their content and not by name or declared type |
| File size | 5 MB. The hosting platform can have a lower request limit |
| Dimensions | 200 to 8000 pixels per side, at most 40 megapixels |
| Animation | Only the first frame is kept |

Every upload is decoded completely and saved again as WebP in two sizes. Damaged files fail here, and metadata such as the GPS position is dropped. The original file is not kept.

| File | Fits into | Used for |
| --- | --- | --- |
| `detail.webp` | 1600 × 1600 | Dish options. This link is saved in `menu_items.image_url` |
| `card.webp` | 800 × 800 | Menu cards and the admin preview |

`menuCardImageUrl()` in `src/lib/menu-images.ts` finds the card size. Older uploads and external links have one size and keep working.

## Storage and access

Files are at `menu-images/<restaurant id>/<image id>/<size>.webp`. The server takes the restaurant from the session, never from the request.

The bucket is public to read by link. A restrictive storage policy stops browsers from listing, adding, changing or deleting anything in it, and stays in force if a wider policy is added later. The bucket has its own size and type limits too. A dish cannot be saved with a tracked image of another restaurant.

## When files are removed

`menu_image_assets` has one row per upload, written before the files are stored.

| Event | Result |
| --- | --- |
| Picture replaced or removed | The old one is removed after the dish is saved |
| Saving the dish fails | The old picture stays |
| Form closed without saving | Uploads from that form are removed |
| Browser closed, or a request lost | The restaurant's next upload removes anything unused for a day |
| Storage does not answer | Tried again at a later cleanup, after 10 minutes |

`rpc_claim_unused_menu_images` decides what is unused. It keeps any image shown by a dish of the restaurant, including archived dishes, or by its cover. It locks the image first, and saving a dish locks it as well, so a picture cannot be removed while a dish starts to use it. A dish saved with an already removed picture gets a 409.

## Rollout

Apply `00032_menu_image_lifecycle.sql` before deploying the application code. It registers the files that dishes use today, so these are cleaned up once they are replaced. Older files that no dish uses are left alone. `sharp`, which Next.js already installed, is now a direct dependency.

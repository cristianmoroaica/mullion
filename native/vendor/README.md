# Vendored third-party sources

## stb_image.h (v2.30, public domain)

<http://nothings.org/stb> — Sean Barrett.

Vendored rather than linked against SDL3_image so the toolkit keeps its single
static binary with no image-library dependency. Only PNG, JPEG and GIF decoding is
compiled in (`STBI_ONLY_PNG` / `STBI_ONLY_JPEG` / `STBI_ONLY_GIF`); the other
formats are excluded to keep the binary small. WebP goes through libwebp.

Do not edit. Replace wholesale to upgrade.

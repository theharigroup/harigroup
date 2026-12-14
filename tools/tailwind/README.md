# Tailwind build

The pages use a pre-built stylesheet, `css/tailwind.css`, instead of the Tailwind CDN script (a third-party script
running on the portal pages was a security risk, and it could not be pinned with a hash).

When you add or change Tailwind classes (in any `.html` file or in `js/`), rebuild it:

```bash
cd tools/tailwind
npx --yes tailwindcss@3.4.17 -c tailwind.config.js -i input.css -o ../../css/tailwind.css --minify
```

Then bump the `?v=` number on the `<link href="css/tailwind.css?v=1">` tag in the pages so browsers fetch the new file.
Classes that are only ever built from pieces of text at run time (for example `'bg-' + colour`) are not found by the
scanner: write the full class name somewhere in the file, or add it to a `safelist` in `tailwind.config.js`.

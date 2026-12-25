# Traceless

Traceless is a free, browser-based tool for inspecting and removing supported metadata from photos and PDFs. Files are processed locally in your browser and are not uploaded to an application server.
🌐 **[EXPLORE LIVE WEBSITE ↗](https://multiversiann.github.io/Traceless/)**
## Advantages

- **Private by design:** Your photos and PDFs stay on your device while you inspect and clean them.
- **Reduce location exposure:** Detects supported GPS metadata in photos and removes it when cleaning. It cannot hide locations visible in the image or metadata in unsupported structures.
- **Cleans photos and PDFs:** Re-encodes photos and removes standard PDF Info fields and catalog-level XMP metadata.
- **Before-and-after transparency:** Review detected metadata before cleaning. The app verifies removal of the metadata it supports; other PDF content, such as attachments or annotations, may still contain personal information.
- **Free and simple:** No account, upload service, or API limits are needed to use the app.
- **Bulk cleaning:** Add multiple photos and PDFs, then clean them individually or all at once.
- **Works offline after loading:** File processing is local and can continue offline while the app remains loaded. Offline availability after a reload depends on your browser cache.

## Run locally

```sh
npm install
npm run dev
```

## Publish on GitHub Pages

1. Push this project to a GitHub repository on the `main` or `master` branch.
2. In the repository, open **Settings → Pages** and set the build and deployment source to **GitHub Actions**.
3. Push a commit (or run the **Deploy to GitHub Pages** workflow from the **Actions** tab). Once the workflow succeeds, GitHub Pages will show the live URL in **Settings → Pages**. For a project repository, it will be `https://<your-github-username>.github.io/<repository-name>/`.

The workflow builds the app using the repository name as its base path, so its assets and logo also load from the project URL.

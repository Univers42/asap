# ASAP Local on the Microsoft Store

Windows Smart App Control only runs apps signed with a certificate Windows trusts, and the
Windows build on GitHub is unsigned. The Store signs an uploaded package for free, so the Store
is how ASAP Local installs on such a PC without anyone turning a protection off.

The package is made by the `osionos desktop store package` workflow
(`.github/workflows/osionos-desktop-store.yml`), which also installs and starts it on every run.

## What only the owner can do

Microsoft checks a person's identity, so these steps cannot be done by a script or an agent.

1. Register at <https://storedeveloper.microsoft.com> with a personal Microsoft account. It is
   free and asks for a government ID and a selfie.
2. In [Partner Center](https://partner.microsoft.com/dashboard), create an app and reserve its
   name. Done on 2026-12-16: the name is `osionos`, Store ID `9NDV3RZQ24K9`.
3. Open the app's **Product identity** page and store its values in this repository, with the
   reserved name (the Store refuses a package that shows another one):

   ```sh
   gh variable set STORE_IDENTITY_NAME          -R Univers42/asap --body '<Package/Identity/Name>'
   gh variable set STORE_PUBLISHER              -R Univers42/asap --body '<Package/Identity/Publisher, starts with CN=>'
   gh variable set STORE_PUBLISHER_DISPLAY_NAME -R Univers42/asap --body '<Package/Properties/PublisherDisplayName>'
   gh variable set STORE_DISPLAY_NAME           -R Univers42/asap --body '<the reserved name, exactly>'
   ```

4. Build the package and download it:

   ```sh
   gh workflow run osionos-desktop-store.yml -R Univers42/asap
   gh run download -R Univers42/asap -n asap-local-store-<version>
   ```

5. In Partner Center, start a submission, upload the `.appx`, fill the pages with the text
   below, and submit. Microsoft reviews it; the listing appears when the review passes.

Not done yet: updates are uploaded by hand, one submission per version. Automating that needs
credentials created in Partner Center after the first submission is live.

## Answers for the submission pages

| Page | Answer |
|---|---|
| Pricing and availability | Free, all markets |
| Category | Productivity |
| Privacy policy URL | `https://github.com/Univers42/asap/blob/main/docs/asap-local-privacy.md` (confirm the text first). The link in the app's own footer goes to the public site's policy, which is written for the online product, not for this edition |
| Age rating | Answer the questionnaire as asked. Two facts it turns on: a web tab opens any website, and the terminal runs any command |
| Restricted capability `runFullTrust` | See the justification below |
| Screenshots | At least one, 1366×768 or larger. Each workflow run keeps a capture of the runner's whole screen with the packaged app on it (`asap-local-store-screenshot`): proof the window drew, and a stand-in until better ones are taken |

**Why the app needs `runFullTrust`:**

> ASAP Local is a desktop (Win32, Electron) app packaged with the Desktop Bridge. It edits files
> in folders the user chooses anywhere on the computer, runs the user's own shell in a built-in
> terminal, and starts helper processes that connect to the databases the user attaches. These
> need the full-trust process model; the app has no UWP entry point.

## Listing text

**Short description**

> Your notes, pages and databases as plain files in a folder on your own computer. No account,
> no server.

**Description**

> ASAP Local is a workspace that lives in a folder on your computer. Each page is a file you can
> read, copy, back up or put under version control like any other.
>
> - Pages with rich blocks, tables and boards, saved as `.omd` files in `Documents/ASAP`.
> - An Explorer for the folders you add, and a terminal that runs your own shell.
> - Attach your own databases: PostgreSQL, MySQL or MariaDB, SQL Server, MongoDB, or a SQLite file.
> - A graph of your pages and their links, and a whiteboard.
> - Open an HTML file as a live preview beside its source.
>
> There is no account and nothing to sign in to. The app sends no usage data.

**Search terms:** notes, markdown, workspace, knowledge base, database, terminal, offline

## After the listing is live

Give the Store ID (the `9…` code in the listing's address) to whoever maintains `install.ps1`:
the Windows install line and the release notes then point to the Store.

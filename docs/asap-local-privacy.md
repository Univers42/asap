# ASAP Local — privacy

*Draft for the owner to confirm before it is given to Microsoft as the privacy policy.*

ASAP Local is a desktop app that keeps your work in a folder on your own computer. It has no
account and we run no server for it.

## What we collect

Nothing. The app has no analytics, no crash reporting and no update check, and it sends us no
information about you, your files or how you use it.

## What stays on your computer

Your pages are files in the workspace folder you choose (by default `Documents/ASAP`). The
app's settings and the logins of the databases you attach are kept in your user profile; the
passwords go in your system's credential store.

## When the app uses the network

Only for things you ask it to do, and then it talks to the service you named, not to us:

- a web page you open in a web tab, or media you embed in a page (a video, a map, a cover image);
- another computer you add under **Add a machine**, reached with the `ssh` already on your computer;
- a database you attach, reached with the address and login you give.

Those services apply their own privacy rules.

## What this statement rests on

The app's source was searched on 2026-12-16 for analytics, crash-reporting and update libraries,
and none was found. The network traffic of a running copy was not captured.

## Contact

Questions go to the issue tracker: <https://github.com/Univers42/asap/issues>.

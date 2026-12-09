# Monito-Monita 🎁

A Christmas gift exchange website (monito-monita / Secret Santa) for your family, barkada or office. Everyone joins on their phone, the draw happens with one tap, and nobody, the organizer included, sees who picked whom.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/bedanicas/monito-monita)

It's free to run on Cloudflare's free plan.

## What it does

- **Join with a password.** Each person chooses their name from your list, sets a password and writes a wish list.
- **Secret code names (optional).** People pick a code name, and their Santa only sees the code name until you reveal real names on party day. Or turn code names off and people join with their real names.
- **Wish lists with links and photos.** Links are clickable, and copying a list from Google Docs keeps its links. Up to 3 photos each.
- **Starter wish lists.** Already collected wish lists in a doc? Paste them in, and each person's wish list is filled in when they join.
- **One-tap draw** with a little celebration, and nobody can pick themselves.
- **Filipino or English wording:** monito-monita and nabunot, or Secret Santa and giftee.
- **Optional emails** telling everyone the draw is done (needs your own domain on Cloudflare).
- **Light and dark mode**, and it works well on phones.

## Set up your party (about 5 minutes)

1. Click **Deploy to Cloudflare** above. Sign in to Cloudflare (or make a free account) and connect GitHub when it asks. It makes a copy of this project for you.
2. When it asks for **ADMIN_KEY**, type a long random password only you know. This is your organizer key. Save it somewhere safe.
3. Click **Deploy**. When it's done, Cloudflare shows your site's link, like `https://monito-monita.yourname.workers.dev`.
4. Open your link and tap **Organizer** at the very bottom of the page. Sign in with your organizer key, then set an **organizer passphrase**. It's a second password that locks everyone's backup copies. Make it different from the key, and save it too, because nobody can recover it.
5. In **Party settings**, set your party name, the wording, and code names on or off. Choose this before anyone joins.
6. In **Names**, add everyone, one name per line, and save.
7. Share the link. When everyone has joined, open **Organizer** and tap **Run the draw**.

### Running the draw

- **Organizer → Draw** pairs everyone who has joined. Each person signs in and taps their gift to see who they picked.
- If you use code names, Santas see their pick's code name and wish list. On party day, **Reveal real names to everyone** shows who each code name really is.
- Someone forgot their password? Use **Reset someone's password**. It keeps their pick.
- Next year: **Start a new …** clears the sign-ups and picks, and keeps the names and settings.

## Optional extras

### Your own link

In the Cloudflare dashboard, go to **Workers & Pages** → your project → **Settings** → **Domains & Routes** → **Add** → **Custom domain**, and type something like `party.yourdomain.com`. Your domain has to be on Cloudflare.

### Emails when the draw is done

1. Turn on email sending for your domain (it must be on Cloudflare):
   ```bash
   npx wrangler email sending enable yourdomain.com
   ```
2. In `wrangler.jsonc`, uncomment the `send_email` and `vars` lines and put in your address, like `party@yourdomain.com`.
3. Deploy again. Then in **Organizer → Names**, add an email after each name: `Jen, jen@example.com`.

The email only says the draw is done and links to your site. It never says who anyone picked.

### Your logo

Add three files next to `index.html`:

- `brand.json`: `{ "name": "Your Group", "link": "https://yourgroup.com" }`
- `logo.svg`: your logo for dark mode (light colored)
- `logo-light.svg`: your logo for light mode (dark colored)

The logo shows at the top left. Without these files, there's no logo.

## Change it on your computer

You need [Node.js](https://nodejs.org).

```bash
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

Then open http://localhost:8787. On your computer, emails are printed in the terminal instead of being sent. Deploy your changes with `npm run deploy`.

## How privacy works

- Each person's wish list, photos and code name are encrypted in their own browser with their password before they're saved.
- The draw pairs anonymous entries. After the draw, each person's wish list is sent to their Santa, encrypted so only that Santa can read it.
- The organizer screen never shows the pairs. The organizer can look one up or see everything in an emergency, but every look-up is written to the organizer log.
- Backup copies are locked with the organizer passphrase, so the organizer can reset a forgotten password without seeing anything else.
- Starter wish lists are the one exception: they're stored unencrypted until that person joins, then deleted. Only paste lists that are already shared.

This protects against accidental peeking. Someone with full access to your Cloudflare account could still change the code, so keep that account to yourself.

## License

MIT. Use it, change it, and share it.

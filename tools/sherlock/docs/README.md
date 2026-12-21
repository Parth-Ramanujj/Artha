<p align="center">
  <br>
  <a href="https://sherlockproject.xyz/" target="_blank"><img src="images/sherlock-logo.png" alt="sherlock"/></a>
  <br>
  <span>Hunt down social media accounts by username across <a href="https://docs.sherlockproject.org/sites">400+ social networks</a></span>
  <br>
</p>

<p align="center">
  <a href="https://docs.sherlockproject.org/installation">Installation</a>
  &nbsp;&nbsp;&nbsp;•&nbsp;&nbsp;&nbsp;
  <a href="https://docs.sherlockproject.org/usage">Usage</a>
  &nbsp;&nbsp;&nbsp;•&nbsp;&nbsp;&nbsp;
  <a href="https://docs.sherlockproject.org/contribute">Contributing</a>
</p>

<p align="center">
<img width="70%" height="70%" src="images/demo.png" alt="demo"/>
</p>


## Installation

<div align="center">
  <a href="https://sponsors.sherlockproject.xyz/go/readme-1"><img src="https://sponsors.sherlockproject.xyz/banner/readme-1" width="100%"></a>
</div>

<div align="center">
<a href="https://sponsors.sherlockproject.xyz/go/readme-2"><img src="https://sponsors.sherlockproject.xyz/banner/readme-2" width="49.8%"></a>&#8202;&#8202;<a href="https://sponsors.sherlockproject.xyz/go/readme-3"><img src="https://sponsors.sherlockproject.xyz/banner/readme-3" width="49.8%"></a>
</div>

<br>

> [!WARNING]  
> Packages for ParrotOS and Ubuntu 24.04, maintained by a third party, appear to be __broken__.  
> Users of these systems should defer to [`uv`](https://docs.astral.sh/uv/)/`pipx`/`pip` or Docker.

| Method | Notes |
| - | - |
| `pipx install sherlock-project` | `pip` or [`uv`](https://docs.astral.sh/uv/) may be used in place of `pipx` |
| `docker run -it --rm sherlock/sherlock` | |
| `dnf install sherlock-project` | |

Community-maintained packages are available for Debian (>= 13), Ubuntu (>= 22.10), Homebrew, Kali, and BlackArch. These packages are not directly supported or maintained by the Sherlock Project.

See all alternative installation methods [here](https://docs.sherlockproject.org/installation).

## General usage

To search for only one user:
```bash
sherlock user123
```

To search for more than one user:
```bash
sherlock user1 user2 user3
```

Accounts found will be stored in an individual text file with the corresponding username (e.g ```user123.txt```).

```console
$ sherlock --help
usage: sherlock [-h] [--version] [--verbose] [--folderoutput FOLDEROUTPUT] [--output OUTPUT] [--csv] [--xlsx] [--site SITE_NAME] [--all | --secondary-only] [--proxy PROXY_URL] [--dump-response]
                [--json JSON_FILE] [--timeout TIMEOUT] [--print-all] [--print-found] [--no-color] [--browse] [--local] [--nsfw] [--txt] [--ignore-exclusions]
                [--input-file FILE]
                [USERNAMES ...]

Sherlock: Find Usernames Across Social Networks (Version 0.16.0)

positional arguments:
  USERNAMES             One or more usernames to check with social networks. Check similar usernames using {?} (replace to '_', '-', '.').

options:
  -h, --help            show this help message and exit
  --version             Display version information and dependencies.
  --verbose, -v, -d, --debug
                        Display extra debugging information and metrics.
  --folderoutput FOLDEROUTPUT, -fo FOLDEROUTPUT
                        If using multiple usernames, the output of the results will be saved to this folder.
  --output OUTPUT, -o OUTPUT
                        If using single username, the output of the result will be saved to this file.
  --csv                 Create Comma-Separated Values (CSV) File.
  --xlsx                Create the standard file for the modern Microsoft Excel spreadsheet (xlsx).
  --site SITE_NAME      Limit analysis to just the listed sites. Add multiple options to specify more than one site.
  --all                 Check the priority platforms (Tier 1), then all other sites (Tier 2). Default: Tier 1 only.
  --secondary-only      Check only the sites outside the priority list (Tier 2).
  --proxy PROXY_URL, -p PROXY_URL
                        Make requests over a proxy. e.g. socks5://127.0.0.1:1080
  --dump-response       Dump the HTTP response to stdout for targeted debugging.
  --json JSON_FILE, -j JSON_FILE
                        Load data from a JSON file or an online, valid, JSON file. Upstream PR numbers also accepted.
  --timeout TIMEOUT     Time (in seconds) to wait for response to requests (Default: 60)
  --print-all           Output sites where the username was not found.
  --print-found         Output sites where the username was found (also if exported as file).
  --no-color            Don't color terminal output
  --browse, -b          Browse to all results on default browser.
  --local, -l           Force the use of the local data.json file.
  --nsfw                Include checking of NSFW sites from default list.
  --txt                 Enable creation of a txt file
  --ignore-exclusions   Ignore upstream exclusions (may return more false positives)
  --input-file FILE
                        Read usernames from FILE, one per line (use - for standard input). Blank lines and lines starting with # are skipped.
```

## Priority platforms

By default Sherlock checks only the **priority platforms** (Tier 1), always in this order, and prints a row for every one of them with its status:

| # | Platform | How it is checked |
|---|---|---|
| 1 | Instagram | profile page |
| 2 | Facebook | profile page (`https://www.facebook.com/{}`) |
| 3 | WhatsApp | not checked: WhatsApp is phone-number based, so there is no username to look up. The row always says `Manual`. |
| 4 | Telegram | `t.me` page |
| 5 | LinkedIn | profile page |
| 6 | YouTube | `@handle` page |
| 7 | X (Twitter) | a third-party Nitter instance; if it is down the row is `Unknown` with a message saying so |

Every other site in the manifest is Tier 2 ("secondary").

```bash
sherlock user123                   # Tier 1 only (PRIORITY section)
sherlock --all user123             # Tier 1, then Tier 2 (PRIORITY, then SECONDARY)
sherlock --secondary-only user123  # Tier 2 only
sherlock --site GitHub user123     # --site overrides the tiers, as before
```

- The list, the order and the display names live in `sherlock_project/resources/priority.json`; the logic is in `sherlock_project/tiers.py`.
- Tier 1 sites are queried one at a time with a short delay (`delay_seconds` in `priority.json`). `--timeout`, `--proxy` and `--dump-response` apply as usual.
- A Tier 1 answer that cannot tell anything about the username (HTTP 429, a server error, LinkedIn's HTTP 999, a login wall or CAPTCHA page) is reported as `Unknown` with "manual check needed" and the profile URL. It is never reported as `Claimed` or `Available`.
- CSV and XLSX reports get a `tier` column (1 or 2), with Tier 1 rows first and all Tier 1 rows always included. The text report lists one line per site: `tier<TAB>site<TAB>status<TAB>url`, followed by the usual total.
- A manifest that contains none of the Tier 1 sites (for example a custom `--json` file) runs exactly as before, without tiers.
- Only existence is checked. Sherlock does not log in, use cookies from an account, solve CAPTCHAs or rotate proxies, and it does not download profile content.

### Running on a hosted free tier (e.g. Render free)

Running locally is the better default. On a free hosted instance, expect:

- the instance sleeps after about 15 minutes without traffic, and has 512 MB RAM;
- no persistent disk, so CSV/XLSX/TXT reports are lost when the instance restarts;
- shared datacenter IP addresses, which Instagram, Facebook and LinkedIn block far more often than a home connection, so more results will be `Unknown` or `WAF`.

## Contributing site definitions

See the [contribution guide](https://sherlockproject.xyz/contribute) and the
[status-code configuration notes](adding-sites.md) for request-method defaults,
optional error codes, and checks for false positives and false negatives.

## Credits

Thank you to everyone who has contributed to Sherlock! ❤️

<a href="https://github.com/sherlock-project/sherlock/graphs/contributors">
  <img src="https://contrib.rocks/image?&columns=25&max=10000&&repo=sherlock-project/sherlock" alt="contributors"/>
</a>

## Star History

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=sherlock-project/sherlock&type=Date&theme=dark" />
  <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=sherlock-project/sherlock&type=Date" />
  <img alt="Sherlock Project Star History Chart" src="https://api.star-history.com/svg?repos=sherlock-project/sherlock&type=Date" />
</picture>

## License

MIT © Sherlock Project<br/>
Creator - [Siddharth Dushantha](https://github.com/sdushantha)

<!-- Reference Links -->

[ext_pypi]: https://pypi.org/project/sherlock-project/
[ext_brew]: https://formulae.brew.sh/formula/sherlock

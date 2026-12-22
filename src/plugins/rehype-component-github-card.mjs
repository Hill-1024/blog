/// <reference types="mdast" />
import { h } from "hastscript";

/**
 * Creates a GitHub Card component.
 *
 * @param {Object} properties - The properties of the component.
 * @param {string} properties.repo - The GitHub repository in the format "owner/repo".
 * @param {import('mdast').RootContent[]} children - The children elements of the component.
 * @returns {import('mdast').Parent} The created GitHub Card component.
 */
export function GithubCardComponent(properties, children) {
	if (Array.isArray(children) && children.length !== 0) {
		return h("div", { class: "hidden" }, [
			'Invalid directive. ("github" directive must be leaf type "::github{repo="owner/repo"}")',
		]);
	}

	if (!properties.repo || !properties.repo.includes("/")) {
		return h(
			"div",
			{ class: "hidden" },
			'Invalid repository. ("repo" attributte must be in the format "owner/repo")',
		);
	}

	const repo = properties.repo;
	const cardUuid = `GC${Math.random().toString(36).slice(-6)}`; // Collisions are not important

	const nAvatar = h(`div#${cardUuid}-avatar`, { class: "gc-avatar" });
	const nLanguage = h(
		`span#${cardUuid}-language`,
		{ class: "gc-language" },
		"Waiting...",
	);

	const nTitle = h("div", { class: "gc-titlebar" }, [
		h("div", { class: "gc-titlebar-left" }, [
			h("div", { class: "gc-owner" }, [
				nAvatar,
				h("div", { class: "gc-user" }, repo.split("/")[0]),
			]),
			h("div", { class: "gc-divider" }, "/"),
			h("div", { class: "gc-repo" }, repo.split("/")[1]),
		]),
		h("div", { class: "github-logo" }),
	]);

	const nDescription = h(
		`div#${cardUuid}-description`,
		{ class: "gc-description" },
		"Waiting for api.github.com...",
	);

	const nStars = h(`div#${cardUuid}-stars`, { class: "gc-stars" }, "00K");
	const nForks = h(`div#${cardUuid}-forks`, { class: "gc-forks" }, "0K");
	const nLicense = h(
		`div#${cardUuid}-license`,
		{ class: "gc-license" },
		"0K",
	);

	const owner = repo.split("/")[0];
	const cacheKey = `mizuki:gh-card:${repo}`;
	const fallbackAvatar = `https://github.com/${encodeURIComponent(owner)}.png?size=64`;
	const nScript = h(
		`script#${cardUuid}-script`,
		{ type: "text/javascript", defer: true },
		`
      (() => {
        const cardId = ${JSON.stringify(cardUuid)};
        const repo = ${JSON.stringify(repo)};
        const cacheKey = ${JSON.stringify(cacheKey)};
        const fallbackAvatar = ${JSON.stringify(fallbackAvatar)};
        const CACHE_TTL = 60 * 60 * 1000;
        const fmt = (n) => Intl.NumberFormat('en-us', { notation: "compact", maximumFractionDigits: 1 }).format(n).replaceAll("\\u202f", '');
        const getEl = (suffix) => document.getElementById(cardId + '-' + suffix);
        const applyAvatar = (url) => {
          const avatarEl = getEl('avatar');
          if (!avatarEl || !url) return;
          avatarEl.style.backgroundImage = 'url(' + JSON.stringify(url) + ')';
          avatarEl.style.backgroundColor = 'transparent';
        };
        const applyData = (data) => {
          const cardEl = getEl('card');
          if (!cardEl) return false;
          const descEl = getEl('description');
          const langEl = getEl('language');
          const forksEl = getEl('forks');
          const starsEl = getEl('stars');
          const licenseEl = getEl('license');
          if (descEl) descEl.innerText = data.description?.replace(/:[a-zA-Z0-9_]+:/g, '') || "Description not set";
          if (langEl) langEl.innerText = data.language || "";
          if (forksEl) forksEl.innerText = typeof data.forks === 'number' ? fmt(data.forks) : "0";
          if (starsEl) starsEl.innerText = typeof data.stargazers_count === 'number' ? fmt(data.stargazers_count) : "0";
          applyAvatar(data.owner?.avatar_url || fallbackAvatar);
          if (licenseEl) licenseEl.innerText = data.license?.spdx_id || "no-license";
          cardEl.classList.remove("fetch-waiting", "fetch-error");
          return true;
        };
        const showError = (isRateLimited) => {
          const cardEl = getEl('card');
          if (!cardEl) return;
          const descEl = getEl('description');
          if (descEl) {
            descEl.innerText = isRateLimited
              ? "GitHub API 请求受限（每小时 60 次），点击前往仓库查看"
              : "暂时无法加载仓库信息，点击前往 GitHub 查看";
          }
          applyAvatar(fallbackAvatar);
          cardEl.classList.remove("fetch-waiting");
          cardEl.classList.add("fetch-error");
        };
        try {
          const raw = localStorage.getItem(cacheKey);
          if (raw) {
            const cached = JSON.parse(raw);
            if (cached?.data && Date.now() - cached.ts < CACHE_TTL) {
              applyData(cached.data);
              return;
            }
          }
        } catch {}
        fetch('https://api.github.com/repos/' + repo, { referrerPolicy: "no-referrer" })
          .then((response) => {
            if (!response.ok) {
              const rateLimited = response.status === 403 || response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0';
              const err = new Error('HTTP ' + response.status);
              err.rateLimited = rateLimited;
              throw err;
            }
            return response.json();
          })
          .then((data) => {
            if (!data || typeof data.stargazers_count !== 'number') {
              throw new Error('Invalid repository payload');
            }
            try {
              localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: {
                description: data.description,
                language: data.language,
                forks: data.forks,
                stargazers_count: data.stargazers_count,
                owner: { avatar_url: data.owner?.avatar_url },
                license: { spdx_id: data.license?.spdx_id },
              }}));
            } catch {}
            applyData(data);
          })
          .catch((err) => {
            showError(Boolean(err?.rateLimited));
            console.warn("[GITHUB-CARD] (Error) Loading card for " + repo + " | " + cardId + ".", err);
          });
      })();
    `,
	);

	return h(
		`a#${cardUuid}-card`,
		{
			class: "card-github fetch-waiting no-styling",
			href: `https://github.com/${repo}`,
			target: "_blank",
			repo,
		},
		[
			nTitle,
			nDescription,
			h("div", { class: "gc-infobar" }, [
				nStars,
				nForks,
				nLicense,
				nLanguage,
			]),
			nScript,
		],
	);
}

/**
 * Post shared-element view transition coordinator for Swup native View Transitions.
 *
 * Activates view-transition-name only for the single matching post during a
 * navigation (title, description, cover), keeping all other cards inside the
 * root snapshot and leaving theme-switch view transitions untouched.
 */

export const POST_VT_PARTS = ["title", "description", "cover"] as const;
export type PostVtPart = (typeof POST_VT_PARTS)[number];

const VT_ROOT_CLASS = "is-swup-view-transition";
const VT_SETTLED_ATTR = "data-vt-settled";
const COVER_DECODE_TIMEOUT_MS = 120;
const STICKY_NAVBAR_OFFSET_PX = 72;

export interface PostVtVisit {
	from?: {
		url: string;
	};
	to: {
		url: string;
		document?: Document;
	};
	trigger?: {
		el?: Element;
	};
	history?: {
		popstate?: boolean;
		direction?: "forwards" | "backwards";
	};
	animation?: {
		animate?: boolean;
		native?: boolean;
	};
	scroll?: {
		reset?: boolean;
	};
}

interface ActivePostTransition {
	postId: string;
	direction: "forward" | "backward";
	parts: Set<PostVtPart>;
}

function prefersReducedMotion(): boolean {
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function normalizePath(rawUrl: string): string {
	try {
		const parsed = new URL(rawUrl, window.location.origin);
		const decoded = decodeURIComponent(parsed.pathname);
		return decoded.endsWith("/") && decoded.length > 1
			? decoded.slice(0, -1)
			: decoded;
	} catch {
		return rawUrl;
	}
}

function toCacheKey(rawUrl: string): string {
	try {
		const parsed = new URL(rawUrl, window.location.origin);
		return parsed.pathname + parsed.search;
	} catch {
		return rawUrl;
	}
}

function hasVisibleRect(el: Element): boolean {
	const rect = el.getBoundingClientRect();
	return (
		rect.width > 0 &&
		rect.height > 0 &&
		rect.bottom > STICKY_NAVBAR_OFFSET_PX &&
		rect.top < window.innerHeight
	);
}

function findPartElement(
	scope: ParentNode,
	part: PostVtPart,
): HTMLElement | null {
	return scope.querySelector<HTMLElement>(`[data-vt-part="${part}"]`);
}

function getTargetDocument(visit: PostVtVisit): Document | null {
	if (visit.to.document) {
		return visit.to.document;
	}

	const cached = window.swup?.cache?.get(toCacheKey(visit.to.url));
	if (!cached?.html || !cached.html.includes("data-vt-post")) {
		return null;
	}

	return new DOMParser().parseFromString(cached.html, "text/html");
}

function getVisibleParts(scope: ParentNode): Set<PostVtPart> {
	const parts = new Set<PostVtPart>();
	for (const part of POST_VT_PARTS) {
		const el = findPartElement(scope, part);
		if (el && hasVisibleRect(el)) {
			parts.add(part);
		}
	}
	return parts;
}

function getAllParts(scope: ParentNode): Set<PostVtPart> {
	const parts = new Set<PostVtPart>();
	for (const part of POST_VT_PARTS) {
		if (findPartElement(scope, part)) {
			parts.add(part);
		}
	}
	return parts;
}

function snapshotCurrentListCards(): Map<string, Set<PostVtPart>> {
	const map = new Map<string, Set<PostVtPart>>();
	const cards = document.querySelectorAll<HTMLElement>(
		"article[data-vt-post]",
	);
	for (const card of cards) {
		const postId = card.getAttribute("data-vt-post");
		if (postId) {
			map.set(postId, getVisibleParts(card));
		}
	}
	return map;
}
function findForwardCard(visit: PostVtVisit): HTMLElement | null {
	const triggerCard =
		visit.trigger?.el?.closest<HTMLElement>("article[data-vt-post]") ?? null;
	if (triggerCard) {
		return triggerCard;
	}

	const targetPath = normalizePath(visit.to.url);
	const cards = document.querySelectorAll<HTMLElement>(
		"article[data-vt-post][data-vt-url]",
	);
	for (const card of cards) {
		const cardUrl = card.getAttribute("data-vt-url");
		if (cardUrl && normalizePath(cardUrl) === targetPath) {
			return card;
		}
	}

	return null;
}

export class PostViewTransitionController {
	private activeTransition: ActivePostTransition | null = null;
	// Tracks cards seen on list pages so first-back navigation to an uncached
	// initial page load (e.g. `/`) can still animate back into the card.
	private knownListCardsByPath = new Map<
		string,
		Map<string, Set<PostVtPart>>
	>();

	shouldUseNativeTransition(visit: PostVtVisit | undefined): boolean {
		return Boolean(
			!document.body.classList.contains("enable-banner") &&
				visit?.animation?.native &&
				visit?.animation?.animate &&
				typeof document.startViewTransition === "function" &&
				!prefersReducedMotion(),
		);
	}

	/**
	 * Marks shared elements on the outgoing DOM right before
	 * `document.startViewTransition` captures the old snapshot.
	 */
	activateForVisit(visit: PostVtVisit): void {
		this.cleanup();
		document.documentElement.classList.add(VT_ROOT_CLASS);

		const listCards = snapshotCurrentListCards();
		if (listCards.size > 0) {
			const fromPath = normalizePath(
				visit.from?.url ?? window.location.pathname,
			);
			this.knownListCardsByPath.set(fromPath, listCards);
		}

		const forwardCard = findForwardCard(visit);
		if (forwardCard) {
			const postId = forwardCard.getAttribute("data-vt-post");
			if (postId) {
				this.activateScope(forwardCard, postId, "forward", null);
			}
			return;
		}

		const currentPost = document.querySelector<HTMLElement>(
			"#post-container[data-vt-post]",
		);
		const postId = currentPost?.getAttribute("data-vt-post");
		if (!currentPost || !postId) {
			return;
		}

		const targetDoc = getTargetDocument(visit);
		const targetCard = targetDoc?.querySelector<HTMLElement>(
			`article[data-vt-post="${CSS.escape(postId)}"]`,
		);
		const targetParts = targetCard
			? getAllParts(targetCard)
			: this.knownListCardsByPath
					.get(normalizePath(visit.to.url))
					?.get(postId);
		if (!targetParts || targetParts.size === 0) {
			return;
		}

		this.activateScope(currentPost, postId, "backward", targetParts);
	}

	/**
	 * Marks matching elements on the swapped incoming DOM inside the
	 * `startViewTransition` update callback before the new snapshot is taken.
	 * Returns the matched cover `<img>` (if any) so readiness can be awaited.
	 */
	applyIncomingState(): HTMLImageElement | null {
		const contentWrapper = document.getElementById("content-wrapper");
		if (contentWrapper) {
			contentWrapper.setAttribute(VT_SETTLED_ATTR, "true");
		}

		const active = this.activeTransition;
		if (!active) {
			return null;
		}

		const selector =
			active.direction === "forward"
				? `#post-container[data-vt-post="${CSS.escape(active.postId)}"]`
				: `article[data-vt-post="${CSS.escape(active.postId)}"]`;
		const targetScope = document.querySelector<HTMLElement>(selector);
		if (!targetScope) {
			return null;
		}

		let coverImg: HTMLImageElement | null = null;
		for (const part of active.parts) {
			const el = findPartElement(targetScope, part);
			if (!el || !hasVisibleRect(el)) {
				continue;
			}
			el.style.viewTransitionName = `post-vt-${part}`;
			if (part === "cover") {
				coverImg = el.querySelector<HTMLImageElement>("img");
			}
		}

		return coverImg;
	}

	/**
	 * Waits briefly for the incoming cover image to decode so the new snapshot
	 * does not capture a blank frame.
	 */
	async waitForCoverReady(img: HTMLImageElement | null): Promise<void> {
		if (!img) {
			return;
		}

		const decodeSafe = () =>
			typeof img.decode === "function"
				? img.decode().catch(() => {})
				: Promise.resolve();

		const ready =
			img.complete && img.naturalWidth > 0
				? decodeSafe()
				: new Promise<void>((resolve) => {
						const finish = () => {
							img.removeEventListener("load", onLoad);
							img.removeEventListener("error", finish);
							resolve();
						};
						const onLoad = () => {
							void decodeSafe().finally(finish);
						};
						img.addEventListener("load", onLoad, { once: true });
						img.addEventListener("error", finish, { once: true });
					});

		await Promise.race([
			ready,
			new Promise<void>((resolve) =>
				window.setTimeout(resolve, COVER_DECODE_TIMEOUT_MS),
			),
		]);
	}

	cleanup(): void {
		document
			.querySelectorAll<HTMLElement>("[data-vt-part]")
			.forEach((el) => {
				if (el.style.viewTransitionName) {
					el.style.viewTransitionName = "";
				}
			});
		document.documentElement.classList.remove(VT_ROOT_CLASS);
		this.activeTransition = null;
	}

	private activateScope(
		oldScope: HTMLElement,
		postId: string,
		direction: "forward" | "backward",
		allowedParts: Set<PostVtPart> | null,
	): void {
		const parts = new Set<PostVtPart>();

		for (const part of POST_VT_PARTS) {
			const oldEl = findPartElement(oldScope, part);
			if (!oldEl || !hasVisibleRect(oldEl)) {
				continue;
			}
			if (allowedParts && !allowedParts.has(part)) {
				continue;
			}
			oldEl.style.viewTransitionName = `post-vt-${part}`;
			parts.add(part);
		}

		if (parts.size > 0) {
			this.activeTransition = { postId, direction, parts };
		}
	}
}

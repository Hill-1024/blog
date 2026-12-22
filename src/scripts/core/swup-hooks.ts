/**
 * Swup 钩子模块
 * 处理页面过渡过程中的各种钩子事件
 */

import { pathsEqual, url } from "../../utils/url-utils";
import {
	PostViewTransitionController,
	type PostVtVisit,
} from "../effects/post-view-transition";
import type { FancyboxHandler } from "../handlers/fancybox-handler";
import type { ScrollHandler } from "../handlers/scroll-handler";
import {
	ANIMATION_CONFIG,
	SWUP_SELECTORS,
	THEME_CONFIG,
} from "./swup-config";

// 钩子处理器接口
export interface SwupHookHandlers {
	fancyboxHandler?: FancyboxHandler;
	scrollHandler?: ScrollHandler;
	showBanner?: () => void;
	initFancybox?: () => void | Promise<void>;
	cleanupFancybox?: () => void;
	initCustomScrollbar?: () => void;
	checkKatex?: () => void;
}

// 访问对象类型
type VisitObject = PostVtVisit;

interface SavedScrollPosition {
	scrollY: number;
	contentTop: number;
}

/**
 * Swup 钩子管理器
 * 负责注册和管理所有 Swup 页面过渡钩子
 */
export class SwupHooksManager {
	private handlers: SwupHookHandlers;
	private postViewTransition = new PostViewTransitionController();
	private isCurrentVisitNative = false;
	private activeVisit: VisitObject | null = null;
	private scrollPositionsByIndex = new Map<number, SavedScrollPosition>();
	private scrollPositionsByUrl = new Map<string, SavedScrollPosition>();
	private activeHistoryIndex = 0;
	private activeUrlKey = "";
	private pendingPopstateScrollByVisit = new WeakMap<object, number>();

	private cachedElements: Map<string, Element | null> = new Map();

	constructor(_bannerEnabled: boolean, handlers: SwupHookHandlers = {}) {
		this.handlers = handlers;
		this.syncActiveHistoryState();
	}

	private getUrlKey(rawUrl: string): string {
		try {
			const parsed = new URL(rawUrl, window.location.origin);
			return parsed.pathname + parsed.search;
		} catch {
			return rawUrl;
		}
	}

	private getCurrentScrollY(): number {
		return Math.max(
			0,
			window.scrollY || document.documentElement.scrollTop || 0,
		);
	}

	private getHistoryIndex(state: unknown): number | null {
		if (
			state &&
			typeof state === "object" &&
			"index" in state &&
			typeof (state as { index?: unknown }).index === "number"
		) {
			return (state as { index: number }).index;
		}
		return null;
	}

	private isBannerMode(): boolean {
		return document.body.classList.contains("enable-banner");
	}

	private syncAnimationModeClass(): void {
		document.documentElement.classList.toggle(
			"swup-island-mode",
			this.isBannerMode(),
		);
	}

	private resolveCssLength(expr: string): number {
		const probe = document.createElement("div");
		probe.style.cssText = `position:fixed;top:0;left:0;width:0;height:${expr};visibility:hidden;pointer-events:none;`;
		document.body.appendChild(probe);
		const px = probe.getBoundingClientRect().height;
		probe.remove();
		return px;
	}

	/**
	 * 计算页面在当前壁纸模式下的稳定内容区起点（`.absolute.w-full.z-30` 的目标 top）。
	 * 基于当前模式与目标路由的 CSS 变量解析，避免受切页/切换模式 380–560ms 动画中间值影响。
	 */
	private getExpectedContentTop(isHomePage: boolean): number {
		const rootFontSize =
			Number.parseFloat(
				getComputedStyle(document.documentElement).fontSize,
			) || 16;
		const isDesktop = window.innerWidth >= 1280;
		const hasBannerForRoute =
			this.isBannerMode() && (isDesktop || isHomePage);
		if (!hasBannerForRoute) {
			return 5.5 * rootFontSize;
		}
		const baseTop = this.resolveCssLength(
			isHomePage
				? "var(--home-banner-height)"
				: "var(--content-banner-height)",
		);
		// banner.css 在桌面端横幅模式首页会给 #main-grid 额外加 padding-top: 1rem
		return baseTop + (isDesktop && isHomePage ? rootFontSize : 0);
	}

	private resolveTargetScrollY(
		saved: SavedScrollPosition | undefined,
		targetUrl: string,
	): number {
		if (!saved) {
			return 0;
		}
		if (saved.scrollY <= 1) {
			return 0;
		}
		const targetIsHome = pathsEqual(targetUrl, url("/"));
		const currentContentTop = this.getExpectedContentTop(targetIsHome);
		const delta = currentContentTop - saved.contentTop;
		return Math.max(0, Math.round(saved.scrollY + delta));
	}

	private syncActiveHistoryState(): void {
		const idx = this.getHistoryIndex(window.history.state);
		this.activeHistoryIndex = idx ?? 0;
		this.activeUrlKey = this.getUrlKey(window.location.href);
	}

	private saveScrollPosition(index: number, urlKey: string): void {
		// popstate 时 window.location.pathname 已切到目标页，必须按离开页 urlKey 判定是否为首页
		const sourcePath = (urlKey || window.location.pathname).split("?")[0];
		const isHomePage = pathsEqual(sourcePath, url("/"));
		const entry: SavedScrollPosition = {
			scrollY: this.getCurrentScrollY(),
			contentTop: this.getExpectedContentTop(isHomePage),
		};
		this.scrollPositionsByIndex.set(index, entry);
		if (urlKey) {
			this.scrollPositionsByUrl.set(urlKey, entry);
		}
	}

	private getPendingScrollY(visit: unknown): number | null {
		if (!visit || typeof visit !== "object") {
			return null;
		}
		return this.pendingPopstateScrollByVisit.get(visit) ?? null;
	}

	private restoreScrollPosition(targetY: number): void {
		if (Math.abs(this.getCurrentScrollY() - targetY) > 1) {
			window.scrollTo({
				top: targetY,
				behavior: "instant",
			});
		}
	}

	private getCachedElement(selector: string): Element | null {
		if (!this.cachedElements.has(selector)) {
			const id = selector.startsWith("#") ? selector.slice(1) : selector;
			if (selector.startsWith("#")) {
				this.cachedElements.set(selector, document.getElementById(id));
			} else {
				this.cachedElements.set(
					selector,
					document.querySelector(selector),
				);
			}
		}
		return this.cachedElements.get(selector) ?? null;
	}

	private clearCache(): void {
		this.cachedElements.clear();
	}

	/**
	 * 注册所有 Swup 钩子
	 */
	registerHooks(): void {
		if (!window.swup) {
			return;
		}
		if ("scrollRestoration" in window.history) {
			window.history.scrollRestoration = "manual";
		}
		this.syncAnimationModeClass();
		this.syncActiveHistoryState();
		window.addEventListener("wallpaper-mode-change", () => {
			this.syncAnimationModeClass();
		});
		this.registerHistoryPopstateHook();
		this.registerLinkClickHook();
		this.registerAnimationHooks();
		this.registerScrollTopHook();
		this.registerContentReplaceHook();
		this.registerVisitStartHook();
		this.registerPageViewHook();
		this.registerVisitEndHook();
	}

	/**
	 * history:popstate 钩子
	 * 浏览器前进/后退时保存当前页滚动高度、记录目标历史条目滚动高度，
	 * 同时启用 View Transitions（避开系统自带手势过渡）。
	 */
	private registerHistoryPopstateHook(): void {
		window.swup!.hooks.before(
			"history:popstate",
			(arg: unknown, ctx: unknown) => {
				const visit = arg as VisitObject;
				const event = (ctx as { event?: PopStateEvent } | undefined)
					?.event;

				// 在离开当前页前保存其滚动高度（供前进/再次返回时恢复）
				this.saveScrollPosition(
					this.activeHistoryIndex,
					this.activeUrlKey,
				);

				// 目标历史条目的滚动高度：优先按 history.state.index 精确匹配，
				// 并按当前壁纸模式的内容区起点补偿偏移，避免跨横幅/非横幅模式退栈错位
				const targetIndex =
					this.getHistoryIndex(event?.state) ??
					this.getHistoryIndex(window.history.state);
				const targetUrlKey = this.getUrlKey(visit.to.url);
				let saved: SavedScrollPosition | undefined;
				if (
					targetIndex !== null &&
					this.scrollPositionsByIndex.has(targetIndex)
				) {
					saved = this.scrollPositionsByIndex.get(targetIndex);
				} else if (this.scrollPositionsByUrl.has(targetUrlKey)) {
					saved = this.scrollPositionsByUrl.get(targetUrlKey);
				}
				const targetY = this.resolveTargetScrollY(saved, visit.to.url);
				this.pendingPopstateScrollByVisit.set(visit, targetY);

				if (visit.scroll) {
					visit.scroll.reset = false;
				}

				this.syncAnimationModeClass();
				const reducedMotion = window.matchMedia(
					"(prefers-reduced-motion: reduce)",
				).matches;
				if (visit.animation) {
					if (event?.hasUAVisualTransition || reducedMotion) {
						visit.animation.animate = false;
						visit.animation.native = false;
					} else if (this.isBannerMode()) {
						// 横幅模式禁用 View Transitions，走旧的 island 过渡并保留高度过渡
						visit.animation.animate = true;
						visit.animation.native = false;
					} else if (
						typeof document.startViewTransition === "function"
					) {
						visit.animation.animate = true;
						visit.animation.native = true;
					} else {
						visit.animation.animate = true;
						visit.animation.native = false;
					}
				}
			},
		);
	}

	/**
	 * 动画阶段钩子
	 * 在 View Transitions 模式下跳过旧的 CSS 淡出/淡入等待，
	 * 并在旧快照截取前激活目标文章的 view-transition-name。
	 */
	private registerAnimationHooks(): void {
		window.swup!.hooks.on("animation:out:start", (arg: unknown) => {
			const visit = arg as VisitObject;
			if (this.postViewTransition.shouldUseNativeTransition(visit)) {
				this.isCurrentVisitNative = true;
				this.postViewTransition.activateForVisit(visit);
			}
		});

		window.swup!.hooks.before(
			"animation:out:await",
			(arg: unknown, ctx: unknown) => {
				const visit = arg as VisitObject;
				if (
					ctx &&
					this.postViewTransition.shouldUseNativeTransition(visit)
				) {
					(ctx as { skip: boolean }).skip = true;
				}
			},
		);

		window.swup!.hooks.before(
			"animation:in:await",
			(arg: unknown, ctx: unknown) => {
				const visit = arg as VisitObject;
				if (
					ctx &&
					this.postViewTransition.shouldUseNativeTransition(visit)
				) {
					(ctx as { skip: boolean }).skip = true;
				}
			},
		);
	}

	/**
	 * scroll:top 钩子
	 * View Transitions 截取新快照前必须瞬时回到顶部，避免 html smooth scroll 干扰
	 */
	private registerScrollTopHook(): void {
		window.swup!.hooks.before(
			"scroll:top",
			(_arg: unknown, ctx: unknown) => {
				if (this.isCurrentVisitNative && ctx) {
					const args = ctx as { options?: ScrollToOptions };
					if (args.options) {
						args.options.behavior = "instant";
					}
				}
			},
		);
		window.swup!.hooks.replace("scroll:top", (arg: unknown, ctx: unknown) => {
			const targetY = this.getPendingScrollY(arg);
			if (targetY !== null) {
				this.restoreScrollPosition(targetY);
				return false;
			}
			const options =
				(ctx as { options?: ScrollToOptions } | undefined)?.options ??
				{};
			window.scrollTo({ top: 0, left: 0, ...options });
			return true;
		});
	}

	/**
	 * link:click 钩子
	 * 处理链接点击时的初始状态
	 */
	private registerLinkClickHook(): void {
		window.swup!.hooks.on("link:click", () => {
			// 移除首次页面加载的延迟
			document.documentElement.style.setProperty(
				"--content-delay",
				"0ms",
			);
		});
	}

	/**
	 * content:replace 钩子
	 * 处理内容替换后的初始化
	 */
	private registerContentReplaceHook(): void {
		window.swup!.hooks.on("content:replace", async (arg: unknown) => {
			this.clearCache();
			const targetY = this.getPendingScrollY(arg);

			if (this.isCurrentVisitNative) {
				const isHomePage = pathsEqual(
					window.location.pathname,
					url("/"),
				);
				this.handleBodyClass(isHomePage);
				this.handleTopRowState(isHomePage);
				this.handleNavbarState(isHomePage, false);
				this.handleBannerTextVisibility(isHomePage);
				this.handleMobileBannerVisibility(isHomePage);

				// 在新快照截取与 applyIncomingState() 之前就将视口瞬时定位到目标高度
				//（普通跳转为 0，退栈为原 y），避免高滚动位置切换到短页面时产生硬拖拽，
				// 并确保新快照里的导航栏材质与共享元素视口位置一步到位。
				this.restoreScrollPosition(targetY ?? 0);
				window.dispatchEvent(new Event("navbar:sync"));

				const coverImg = this.postViewTransition.applyIncomingState();
				await this.postViewTransition.waitForCoverReady(coverImg);
				this.restoreScrollPosition(targetY ?? 0);
				window.dispatchEvent(new Event("navbar:sync"));
				// Defer non-snapshot work so the View Transition starts immediately
				// and stays on the compositor without main-thread contention.
				return;
			}

			this.syncRouteShell(window.location.pathname);

			if (targetY !== null) {
				this.restoreScrollPosition(targetY);
				window.dispatchEvent(new Event("navbar:sync"));
			}

			// 不阻塞 island 淡入：重初始化放到下一帧/异步执行，避免新内容长时间停在 opacity: 0 空白状态
			this.handlers.checkKatex?.();
			this.handlers.initCustomScrollbar?.();
			this.handleTOCReinit();
			this.reinitSemifullScrollDetection();
			void this.handlers.initFancybox?.();
		});
	}

	/**
	 * visit:start 钩子
	 * 处理页面访问开始时的状态
	 */
	private registerVisitStartHook(): void {
		window.swup!.hooks.on("visit:start", (arg: unknown) => {
			const visit = arg as VisitObject;
			this.activeVisit = visit;
			const isPopstate = Boolean(visit.history?.popstate);

			// 非 popstate（普通点击跳转/swup.navigate）时，记录离开页面的滚动高度
			if (!isPopstate) {
				const fromIndex =
					this.getHistoryIndex(window.history.state) ??
					this.activeHistoryIndex;
				const fromUrlKey = this.getUrlKey(
					visit.from?.url ?? window.location.href,
				);
				this.saveScrollPosition(fromIndex, fromUrlKey);
			}

			const reducedMotion = window.matchMedia(
				"(prefers-reduced-motion: reduce)",
			).matches;
			this.syncAnimationModeClass();
			if (visit.animation) {
				if (reducedMotion || this.isBannerMode()) {
					// 横幅模式强制走旧的 island 过渡；其他模式保留 View Transitions
					visit.animation.native = false;
				}
			}

			this.isCurrentVisitNative =
				this.postViewTransition.shouldUseNativeTransition(visit);

			// 清理上一页的 Fancybox
			this.handlers.cleanupFancybox?.();

			// View Transitions 模式下延迟到 content:replace（startViewTransition 回调内）
			// 再切换外壳与 banner 高度，确保旧快照不被提前修改、新快照直接落在最终位置。
			if (!this.isCurrentVisitNative) {
				const isHomePage = pathsEqual(visit.to.url, url("/"));
				this.handleBodyClass(isHomePage);
				this.handleTopRowState(isHomePage);
				this.handleBannerTextVisibility(isHomePage);
				this.handleMobileBannerVisibility(isHomePage);
				this.handleNavbarState(isHomePage);

				// 扩展页面高度防止滚动动画跳跃
				this.extendPageHeight(false);
			}

			// 隐藏 TOC
			this.hideTOC();
		});
	}

	/**
	 * page:view 钩子
	 * 处理页面视图显示
	 */
	private registerPageViewHook(): void {
		window.swup!.hooks.on("page:view", (arg: unknown) => {
			const targetY = this.getPendingScrollY(arg);
			const isRestoringPopstate = targetY !== null;

			if (!this.isCurrentVisitNative) {
				this.syncRouteShell(window.location.pathname);
				// 扩展页面高度（View Transitions 模式下无需 300vh 撑高）
				this.extendPageHeight(false);
			}

			// 更新当前激活的历史条目索引（此时 Swup 已完成 pushState/popstate）
			this.syncActiveHistoryState();

			if (isRestoringPopstate) {
				// 退栈返回：确保停留在目标高度，不回到顶部
				this.restoreScrollPosition(targetY);
			} else {
				// 普通跳转：瞬时回到页面顶部
				window.scrollTo({
					top: 0,
					behavior: "instant",
				});
			}
			window.dispatchEvent(new Event("navbar:sync"));

			// 同步主题状态
			this.syncThemeState();

			// 触发页面加载完成事件
			this.dispatchPageLoadedEvent();
		});
	}

	/**
	 * visit:end 钩子
	 * 处理页面访问结束时的清理
	 */
	private registerVisitEndHook(): void {
		const finishVisit = (arg: unknown) => {
			const endedVisit = arg as VisitObject | undefined;
			if (
				endedVisit &&
				this.activeVisit &&
				endedVisit !== this.activeVisit
			) {
				return;
			}
			this.postViewTransition.cleanup();
			this.isCurrentVisitNative = false;
			this.activeVisit = null;
		};

		window.swup!.hooks.on("visit:abort", finishVisit);
		window.swup!.hooks.on("visit:fail", finishVisit);
		window.swup!.hooks.on("visit:end", (arg: unknown) => {
			const endedVisit = arg as VisitObject | undefined;
			if (
				endedVisit &&
				this.activeVisit &&
				endedVisit !== this.activeVisit
			) {
				return;
			}
			const wasNative = this.isCurrentVisitNative;
			finishVisit(arg);

			if (wasNative) {
				this.handlers.checkKatex?.();
				this.handlers.initCustomScrollbar?.();
				this.handleTOCReinit();
				this.reinitSemifullScrollDetection();
				void this.handlers.initFancybox?.();
			}

			setTimeout(() => {
				// 隐藏高度扩展元素
				this.extendPageHeight(true);

				// 显示 TOC
				this.showTOC();
			}, ANIMATION_CONFIG.heightExtendDelay);
		});
	}

	// ==================== 私有辅助方法 ====================

	/**
	 * 处理 TOC 重新初始化
	 */
	private handleTOCReinit(): void {
		const tocWrapper = this.getCachedElement(SWUP_SELECTORS.tocWrapper);
		const isArticlePage = tocWrapper !== null;

		if (isArticlePage) {
			const tocElement = this.getCachedElement(
				SWUP_SELECTORS.tableOfContents,
			);
			const hasDesktopTOC =
				tocElement && typeof (tocElement as any).init === "function";
			const hasMobileTOC =
				typeof (window as any).mobileTOCInit === "function";

			if (hasDesktopTOC || hasMobileTOC) {
				setTimeout(() => {
					if (hasDesktopTOC) {
						(tocElement as any).init();
					}
					if (hasMobileTOC) {
						(window as any).mobileTOCInit();
					}
				}, ANIMATION_CONFIG.tocReadyDelay);
			}
		}
	}

	/**
	 * 同步导航栏滚动材质状态
	 */
	private reinitSemifullScrollDetection(): void {
		if (typeof window.initSemifullScrollDetection === "function") {
			window.initSemifullScrollDetection();
		}
	}

	/**
	 * 处理 body class
	 */
	private handleBodyClass(isHomePage: boolean): void {
		const bodyElement = this.getCachedElement("body");
		if (bodyElement) {
			if (isHomePage) {
				bodyElement.classList.add("lg:is-home");
			} else {
				bodyElement.classList.remove("lg:is-home");
			}
		}
	}

	/**
	 * 同步 Swup 容器之外的持久化页面外壳。
	 * `#top-row` 不会随 `<main>` 一起替换，必须根据目标路径显式更新。
	 */
	private handleTopRowState(isHomePage: boolean): void {
		const topRow = this.getCachedElement(SWUP_SELECTORS.topRow);
		if (!topRow) {
			return;
		}

		topRow.classList.toggle("home-top-row", isHomePage);
		topRow.classList.toggle("content-top-row", !isHomePage);
	}

	/**
	 * 在访问开始和内容替换后都校准外壳，兼容回退/前进与直接导航。
	 */
	private syncRouteShell(pathname: string): void {
		const isHomePage = pathsEqual(pathname, url("/"));
		this.handleBodyClass(isHomePage);
		this.handleTopRowState(isHomePage);
		this.handleNavbarState(isHomePage);
	}

	/**
	 * 处理 Banner 文字可见性
	 */
	private handleBannerTextVisibility(isHomePage: boolean): void {
		const bannerTextOverlay = this.getCachedElement(
			SWUP_SELECTORS.bannerTextOverlay,
		);
		if (bannerTextOverlay) {
			const bannerTitle = bannerTextOverlay.querySelector<HTMLElement>(
				"[data-banner-title]",
			);

			if (isHomePage) {
				bannerTextOverlay.classList.remove("hidden");
				bannerTextOverlay.setAttribute("aria-hidden", "false");
				if (bannerTextOverlay instanceof HTMLElement) {
					bannerTextOverlay.inert = false;
				}
				bannerTitle?.setAttribute("role", "heading");
				bannerTitle?.setAttribute("aria-level", "1");
			} else {
				bannerTextOverlay.classList.add("hidden");
				bannerTextOverlay.setAttribute("aria-hidden", "true");
				if (bannerTextOverlay instanceof HTMLElement) {
					bannerTextOverlay.inert = true;
				}
				bannerTitle?.removeAttribute("role");
				bannerTitle?.removeAttribute("aria-level");
			}
		}
	}

	/**
	 * 处理 Navbar 状态
	 */
	private handleNavbarState(
		isHomePage: boolean,
		reinitScroll = true,
	): void {
		const navbar = this.getCachedElement(SWUP_SELECTORS.navbar);
		if (navbar) {
			navbar.setAttribute("data-is-home", isHomePage.toString());

			if (
				reinitScroll &&
				typeof window.initSemifullScrollDetection === "function"
			) {
				window.initSemifullScrollDetection();
			}
		}
	}

	/**
	 * 处理移动端 Banner 可见性
	 */
	private handleMobileBannerVisibility(isHomePage: boolean): void {
		const bannerWrapper = this.getCachedElement(
			SWUP_SELECTORS.bannerWrapper,
		);
		const mainContentWrapper = this.getCachedElement(
			".absolute.w-full.z-30",
		);

		if (bannerWrapper && mainContentWrapper) {
			if (isHomePage) {
				// 首页：让壁纸和内容锚点在同一帧开始回到横幅布局。
				// Banner 本身通过 opacity 过渡，不再等待延迟后突然出现。
				bannerWrapper.classList.remove("mobile-hide-banner");
				mainContentWrapper.classList.remove("mobile-main-no-banner");
			} else {
				// 非首页：保留 Banner 的高度与波浪，和内容锚点一起淡出/上移。
				// 由 CSS 在过渡结束后维持不可交互的透明层，避免 display:none
				// 把壁纸边缘从页面切换中间直接裁掉。
				bannerWrapper.classList.add("mobile-hide-banner");
				mainContentWrapper.classList.add("mobile-main-no-banner");
			}
		}
	}

	/**
	 * 扩展/隐藏页面高度
	 */
	private extendPageHeight(hide: boolean): void {
		const heightExtend = this.getCachedElement(
			SWUP_SELECTORS.pageHeightExtend,
		);
		if (!heightExtend) {
			return;
		}

		// 只在 Banner 模式下启用高度扩展
		// fullscreen/none 模式内容往往不足一屏，如果强行扩展高度，
		// 会导致滚动条在页面过渡期间闪现，引发布局左右抖动
		const isBannerMode = document.body.classList.contains("enable-banner");
		if (!isBannerMode) {
			return;
		}

		if (hide) {
			heightExtend.classList.add("hidden");
		} else {
			heightExtend.classList.remove("hidden");
		}
	}

	/**
	 * 隐藏 TOC
	 */
	private hideTOC(): void {
		const toc = this.getCachedElement(SWUP_SELECTORS.tocWrapper);
		if (toc) {
			toc.classList.add("toc-not-ready");
		}
	}

	/**
	 * 显示 TOC
	 *
	 * The rail's visibility is owned by the TOC component: it adds
	 * `toc-not-ready` whenever there are no usable headings. Revealing it
	 * unconditionally here re-exposed the empty rail after every Swup
	 * navigation, while a hard reload kept it hidden.
	 */
	private showTOC(): void {
		const toc = this.getCachedElement(SWUP_SELECTORS.tocWrapper);
		if (!toc) {
			return;
		}

		const tableOfContents = toc.querySelector(
			SWUP_SELECTORS.tableOfContents,
		);
		if (tableOfContents?.getAttribute("data-loaded") === "true") {
			toc.classList.remove("toc-not-ready");
		}
	}

	/**
	 * 同步主题状态
	 * 解决从首页进入文章页面时代码块渲染问题
	 */
	private syncThemeState(): void {
		const storedTheme =
			localStorage.getItem(THEME_CONFIG.themeStorageKey) ||
			THEME_CONFIG.lightMode;
		const isDark = storedTheme === THEME_CONFIG.darkMode;
		const expectedTheme = isDark
			? THEME_CONFIG.darkExpressiveTheme
			: THEME_CONFIG.lightExpressiveTheme;

		const currentTheme =
			document.documentElement.getAttribute("data-theme");
		const hasDarkClass =
			document.documentElement.classList.contains("dark");

		// 如果主题不匹配，使用批量更新减少重绘
		if (currentTheme !== expectedTheme || hasDarkClass !== isDark) {
			requestAnimationFrame(() => {
				// 同步 data-theme 属性
				if (currentTheme !== expectedTheme) {
					document.documentElement.setAttribute(
						"data-theme",
						expectedTheme,
					);
				}
				// 同步 dark class
				if (hasDarkClass !== isDark) {
					if (isDark) {
						document.documentElement.classList.add("dark");
					} else {
						document.documentElement.classList.remove("dark");
					}
				}
			});
		}
	}

	/**
	 * 触发页面加载完成事件
	 * 用于初始化评论系统
	 */
	private dispatchPageLoadedEvent(): void {
		setTimeout(() => {
			if (
				document.getElementById("tcomment") ||
				document.getElementById("giscus-container")
			) {
				const pageLoadedEvent = new CustomEvent("mizuki:page:loaded", {
					detail: {
						path: window.location.pathname,
						timestamp: Date.now(),
					},
				});
				document.dispatchEvent(pageLoadedEvent);
				console.log(
					"Layout: 触发 mizuki:page:loaded 事件，路径:",
					window.location.pathname,
				);
			}
		}, ANIMATION_CONFIG.commentInitDelay);
	}

	/**
	 * 更新处理器
	 */
	updateHandlers(handlers: Partial<SwupHookHandlers>): void {
		this.handlers = { ...this.handlers, ...handlers };
	}
}

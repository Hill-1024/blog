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

/**
 * Swup 钩子管理器
 * 负责注册和管理所有 Swup 页面过渡钩子
 */
export class SwupHooksManager {
	private handlers: SwupHookHandlers;
	private postViewTransition = new PostViewTransitionController();
	private isCurrentVisitNative = false;

	private cachedElements: Map<string, Element | null> = new Map();

	constructor(_bannerEnabled: boolean, handlers: SwupHookHandlers = {}) {
		this.handlers = handlers;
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
	 * 浏览器前进/后退时也启用 View Transitions（避开系统自带手势过渡）
	 */
	private registerHistoryPopstateHook(): void {
		window.swup!.hooks.before(
			"history:popstate",
			(arg: unknown, ctx: unknown) => {
				const visit = arg as VisitObject;
				const event = (ctx as { event?: PopStateEvent } | undefined)
					?.event;
				if (
					visit.animation &&
					typeof document.startViewTransition === "function" &&
					!event?.hasUAVisualTransition &&
					!window.matchMedia("(prefers-reduced-motion: reduce)")
						.matches
				) {
					visit.animation.animate = true;
					visit.animation.native = true;
					if (visit.scroll) {
						visit.scroll.reset = true;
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
		window.swup!.hooks.on("content:replace", async () => {
			this.clearCache();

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

				const coverImg = this.postViewTransition.applyIncomingState();
				await this.postViewTransition.waitForCoverReady(coverImg);
				// Defer non-snapshot work so the View Transition starts immediately
				// and stays on the compositor without main-thread contention.
				return;
			}

			this.syncRouteShell(window.location.pathname);

			// 初始化新页面的图片、公式、滚动条和 TOC
			await this.handlers.initFancybox?.();
			this.handlers.checkKatex?.();
			this.handlers.initCustomScrollbar?.();

			// 处理 TOC 重新初始化
			this.handleTOCReinit();

			// 重新初始化 semifull 模式滚动检测
			this.reinitSemifullScrollDetection();
		});
	}

	/**
	 * visit:start 钩子
	 * 处理页面访问开始时的状态
	 */
	private registerVisitStartHook(): void {
		window.swup!.hooks.on("visit:start", (arg: unknown) => {
			const visit = arg as VisitObject;
			const reducedMotion = window.matchMedia(
				"(prefers-reduced-motion: reduce)",
			).matches;
			if (reducedMotion && visit.animation) {
				visit.animation.native = false;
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
		window.swup!.hooks.on("page:view", () => {
			if (!this.isCurrentVisitNative) {
				this.syncRouteShell(window.location.pathname);
				// 扩展页面高度（View Transitions 模式下无需 300vh 撑高）
				this.extendPageHeight(false);
			}

			// 滚动到页面顶部并同步导航栏区域状态
			window.scrollTo({
				top: 0,
				behavior: "instant",
			});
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
		const finishVisit = () => {
			this.postViewTransition.cleanup();
			this.isCurrentVisitNative = false;
		};

		window.swup!.hooks.on("visit:abort", finishVisit);
		window.swup!.hooks.on("visit:fail", finishVisit);
		window.swup!.hooks.on("visit:end", (_visit: unknown) => {
			const wasNative = this.isCurrentVisitNative;
			finishVisit();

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

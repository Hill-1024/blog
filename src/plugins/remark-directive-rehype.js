import { h } from "hastscript";
import remarkDirective from "remark-directive";
import { visit } from "unist-util-visit";

const SUPPORTED_CONTAINER_DIRECTIVES = new Set([
	"note",
	"tip",
	"important",
	"caution",
	"warning",
	"github",
]);

const SUPPORTED_LEAF_DIRECTIVES = new Set(["github"]);

const SUPPORTED_TEXT_DIRECTIVES = new Set(["spoiler"]);

const MAX_DIRECTIVE_NAME_LENGTH = Math.max(
	...[
		...SUPPORTED_CONTAINER_DIRECTIVES,
		...SUPPORTED_LEAF_DIRECTIVES,
		...SUPPORTED_TEXT_DIRECTIVES,
	].map((name) => name.length),
);

function isAsciiNameChar(code) {
	return (
		code !== null &&
		((code >= 97 && code <= 122) || // a-z
			(code >= 65 && code <= 90) || // A-Z
			(code >= 48 && code <= 57) || // 0-9
			code === 45 || // -
			code === 95) // _
	);
}

function isDirectiveBoundary(code, requireOpenBracket) {
	if (requireOpenBracket) {
		return code === 91; // '['
	}
	// EOF / 换行 / 空白 / '[' / '{'
	return code === null || code <= 32 || code === 91 || code === 123;
}

/**
 * 构造 micromark 词法前置检查器：在不产生任何 token 副作用的前提下，
 * 仅放行白名单内的指令前缀，其余 `:` / `::` / `:::` 直接 nok 退回标准 CommonMark 解析。
 */
function createPrefixCheck({
	minColons,
	maxColons,
	allowedNames,
	requireOpenBracket = false,
}) {
	return {
		partial: true,
		tokenize(effects, ok, nok) {
			let colons = 0;
			let name = "";

			function start(code) {
				if (code === 58) {
					effects.consume(code);
					colons += 1;
					if (colons > maxColons) {
						return nok(code);
					}
					return start;
				}
				if (colons < minColons) {
					return nok(code);
				}
				return readName(code);
			}

			function readName(code) {
				if (isAsciiNameChar(code)) {
					if (name.length >= MAX_DIRECTIVE_NAME_LENGTH) {
						return nok(code);
					}
					effects.consume(code);
					name += String.fromCharCode(code);
					return readName;
				}
				if (
					allowedNames.has(name) &&
					isDirectiveBoundary(code, requireOpenBracket)
				) {
					return ok(code);
				}
				return nok(code);
			}

			return start;
		},
	};
}

function guardDirectiveConstruct(construct, options) {
	const prefixCheck = createPrefixCheck(options);
	const { requireNonEmptyLabel = false } = options;

	return {
		...construct,
		tokenize(effects, ok, nok) {
			const self = this;

			function runConstruct(code) {
				if (!requireNonEmptyLabel) {
					return construct.tokenize.call(self, effects, ok, nok)(code);
				}

				const startEventIndex = self.events.length;
				function validateLabelAndOk(endCode) {
					for (let i = startEventIndex; i < self.events.length; i++) {
						const [kind, token] = self.events[i];
						if (
							kind === "exit" &&
							token.type === "directiveTextLabelString" &&
							self.sliceSerialize(token).length > 0
						) {
							return ok(endCode);
						}
					}
					return nok(endCode);
				}

				return construct.tokenize.call(
					self,
					effects,
					validateLabelAndOk,
					nok,
				)(code);
			}

			return effects.check(prefixCheck, runConstruct, nok);
		},
	};
}

/**
 * 替代裸 remark-directive：在 micromark 词法层即限制指令白名单，
 * 避免中文冒号（如 `:一个循环`）、端口（`localhost:8080`）或链接前冒号被误切分为 directive token。
 */
export function remarkStrictDirective() {
	remarkDirective.call(this);

	const data = this.data();
	const extensions = data.micromarkExtensions;
	if (!Array.isArray(extensions) || extensions.length === 0) {
		return;
	}

	const directiveExt = extensions[extensions.length - 1];
	if (directiveExt?.text?.[58]) {
		directiveExt.text[58] = guardDirectiveConstruct(directiveExt.text[58], {
			minColons: 1,
			maxColons: 1,
			allowedNames: SUPPORTED_TEXT_DIRECTIVES,
			requireOpenBracket: true,
			requireNonEmptyLabel: true,
		});
	}

	if (Array.isArray(directiveExt?.flow?.[58])) {
		const [containerConstruct, leafConstruct] = directiveExt.flow[58];
		directiveExt.flow[58] = [
			containerConstruct
				? guardDirectiveConstruct(containerConstruct, {
						minColons: 3,
						maxColons: Infinity,
						allowedNames: SUPPORTED_CONTAINER_DIRECTIVES,
					})
				: containerConstruct,
			leafConstruct
				? guardDirectiveConstruct(leafConstruct, {
						minColons: 2,
						maxColons: 2,
						allowedNames: SUPPORTED_LEAF_DIRECTIVES,
					})
				: leafConstruct,
		];
	}
}

export function parseDirectiveNode() {
	return (tree) => {
		visit(tree, (node) => {
			if (
				node.type === "containerDirective" ||
				node.type === "leafDirective" ||
				node.type === "textDirective"
			) {
				const data = node.data || (node.data = {});
				node.attributes = node.attributes || {};
				if (
					node.children.length > 0 &&
					node.children[0].data &&
					node.children[0].data.directiveLabel
				) {
					// Add a flag to the node to indicate that it has a directive label
					node.attributes["has-directive-label"] = true;
				}
				const hast = h(node.name, node.attributes);

				data.hName = hast.tagName;
				data.hProperties = hast.properties;
			}
		});
	};
}

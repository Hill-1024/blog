import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeComponents from "rehype-components";
import rehypeExternalLinks from "rehype-external-links";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import remarkMath from "remark-math";
import remarkSectionize from "remark-sectionize";
import { visit } from "unist-util-visit";

import { AdmonitionComponent } from "../src/plugins/rehype-component-admonition.mjs";
import { GithubCardComponent } from "../src/plugins/rehype-component-github-card.mjs";
import { rehypeImageWidth } from "../src/plugins/rehype-image-width.mjs";
import { rehypeWrapTable } from "../src/plugins/rehype-wrap-table.mjs";
import { remarkContent } from "../src/plugins/remark-content.mjs";
import {
	parseDirectiveNode,
	remarkStrictDirective,
} from "../src/plugins/remark-directive-rehype.js";
import { remarkFixGithubAdmonitions } from "../src/plugins/remark-fix-github-admonitions.js";
import { remarkMermaid } from "../src/plugins/remark-mermaid.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function createProcessor(extraRemarkPlugins = []) {
	return createMarkdownProcessor({
		remarkPlugins: [
			remarkMath,
			remarkStrictDirective,
			...extraRemarkPlugins,
			remarkFixGithubAdmonitions,
			remarkContent,
			remarkSectionize,
			parseDirectiveNode,
			remarkMermaid,
		],
		rehypePlugins: [
			rehypeKatex,
			[
				rehypeExternalLinks,
				{
					target: "_blank",
					rel: ["nofollow", "noopener", "noreferrer"],
				},
			],
			rehypeSlug,
			rehypeWrapTable,
			[
				rehypeComponents,
				{
					components: {
						github: GithubCardComponent,
						note: (x, y) => AdmonitionComponent(x, y, "note"),
						tip: (x, y) => AdmonitionComponent(x, y, "tip"),
						important: (x, y) =>
							AdmonitionComponent(x, y, "important"),
						caution: (x, y) => AdmonitionComponent(x, y, "caution"),
						warning: (x, y) => AdmonitionComponent(x, y, "warning"),
					},
				},
			],
			rehypeAutolinkHeadings,
			rehypeImageWidth,
		],
	});
}

test("rejects non-directive colons in the micromark lexer (zero fake directive AST nodes)", async () => {
	const directiveNodes = [];
	const captureDirectives = () => (tree) => {
		visit(tree, (node) => {
			if (
				node.type === "textDirective" ||
				node.type === "leafDirective" ||
				node.type === "containerDirective"
			) {
				directiveNodes.push({ type: node.type, name: node.name });
			}
		});
	};

	const processor = await createProcessor([captureDirectives]);
	const md = `
# 原初

实现得非常朴素:一个循环,把用户输入塞进消息列表,调大模型,把回复再塞回去.

多亏了前期的架构设计:不同模块开发者的代码区完全互不侵入,省掉了不少合并冲突.

回看这几段旧代码,总觉得挺奇妙的:那时候我还没正经学过agent,只是凭对大模型接口的粗浅理解.

这也让我更相信:学新东西最好的办法就是先跑起来,在实践中慢慢修正自己的理解.

算是这趟旅程的一个记号:一个还没入门的人,靠着朴素的想法写下的第一段代码.

包括但不限于:伪装身份,覆盖认知等

PS:之前在macos上也能跑出第二段的,现在不知道为什么复现不出来了(悲)
`;
	const { code, metadata } = await processor.render(md);

	assert.deepEqual(directiveNodes, []);
	assert.match(code, /实现得非常朴素:一个循环,/);
	assert.match(code, /架构设计:不同模块开发者的代码区完全互不侵入,/);
	assert.match(code, /总觉得挺奇妙的:那时候我还没正经学过agent,/);
	assert.match(code, /这也让我更相信:学新东西最好的办法就是先跑起来,/);
	assert.match(code, /算是这趟旅程的一个记号:一个还没入门的人,/);
	assert.match(code, /包括但不限于:伪装身份,/);
	assert.match(code, /PS:之前在macos上也能跑出第二段的,/);
	assert.doesNotMatch(code, /<一个循环>|<伪装身份>/);

	assert.equal(
		metadata.frontmatter.excerpt,
		"实现得非常朴素:一个循环,把用户输入塞进消息列表,调大模型,把回复再塞回去.",
	);
});

test("preserves CommonMark links, inline math, brackets, attributes, and unknown fences after colons", async () => {
	const processor = await createProcessor();
	const md = `
详见:React[官方文档](https://react.dev) 与 价格:100$x+1$

访问 localhost:8080/api 时间 12:30:45 字段 foo:bar 和 a:b:c

参数:list[int] 以及 参数:list[**int**] 与 样式:btn{size="sm"}

嵌套:outer[前:inner后] 与 :outer[含:spoiler[秘密]] 与 裸:spoiler 与 空:spoiler[] 与 未闭合:spoiler[abc

::before

::unknown[标签]{a="1"}

:::unknown
保留段落内容:测试冒号
:::

第一段紧接无效容器
:::unknown
不会中断或吞掉正文
`;
	const { code } = await processor.render(md);

	assert.match(
		code,
		/详见:React<a href="https:\/\/react\.dev"[^>]*>官方文档<\/a>/,
	);
	assert.match(code, /价格:100<span class="katex">/);
	assert.match(
		code,
		/访问 localhost:8080\/api 时间 12:30:45 字段 foo:bar 和 a:b:c/,
	);
	assert.match(code, /参数:list\[int\]/);
	assert.match(code, /参数:list\[<strong>int<\/strong>\]/);
	assert.match(code, /样式:btn\{size=[“"]sm[”"]\}/);
	assert.match(code, /嵌套:outer\[前:inner后\]/);
	assert.match(code, /:outer\[含<spoiler>秘密<\/spoiler>\]/);
	assert.match(code, /裸:spoiler 与 空:spoiler\[\] 与 未闭合:spoiler\[abc/);
	assert.match(code, /<p>::before<\/p>/);
	assert.match(code, /<p>::unknown\[标签\]\{a=[“"]1[”"]\}<\/p>/);
	assert.match(code, /:::unknown[\s\S]*保留段落内容:测试冒号/);
	assert.match(code, /第一段紧接无效容器[\s\S]*不会中断或吞掉正文/);
	assert.doesNotMatch(
		code,
		/<React>|<8080>|<bar>|<list>|<btn|<before>|<unknown>/,
	);
});

test("keeps supported directives working (spoiler, admonitions, github cards)", async () => {
	const processor = await createProcessor();
	const md = `
这是:spoiler[**加粗**:含冒号]测试

> [!NOTE]
> GitHub 提示框:含冒号

::::tip[自定义标题]
指令提示框:含冒号
::::

紧接段落后的提示框
:::warning
可以正常中断段落
:::

::github{repo="Hill-1024/blog"}

:::github{repo="Hill-1024/blog"}
:::
`;
	const { code } = await processor.render(md);

	assert.match(
		code,
		/这是<spoiler><strong>加粗<\/strong>:含冒号<\/spoiler>测试/,
	);
	assert.match(code, /class="admonition bdm-note"/);
	assert.match(code, /GitHub 提示框:含冒号/);
	assert.match(code, /class="admonition bdm-tip"/);
	assert.match(code, /自定义标题/);
	assert.match(code, /指令提示框:含冒号/);
	assert.match(code, /class="admonition bdm-warning"/);
	assert.match(code, /可以正常中断段落/);
	const githubCards =
		code.match(/class="card-github fetch-waiting no-styling"/g) || [];
	assert.equal(githubCards.length, 2);
});

test("ensures expressive-code.css is imported and astro.config.mjs uses remarkStrictDirective", () => {
	const markdownAstro = fs.readFileSync(
		path.join(rootDir, "src/components/misc/Markdown.astro"),
		"utf8",
	);
	const encryptorAstro = fs.readFileSync(
		path.join(rootDir, "src/components/features/auth/Encryptor.astro"),
		"utf8",
	);
	const astroConfig = fs.readFileSync(
		path.join(rootDir, "astro.config.mjs"),
		"utf8",
	);

	assert.match(
		markdownAstro,
		/import\s+["']@\/styles\/expressive-code\.css["']/,
	);
	assert.match(
		encryptorAstro,
		/import\s+["']@\/styles\/expressive-code\.css["']/,
	);
	assert.match(astroConfig, /remarkStrictDirective/);
	assert.doesNotMatch(astroConfig, /import\s+remarkDirective\s+from/);
});

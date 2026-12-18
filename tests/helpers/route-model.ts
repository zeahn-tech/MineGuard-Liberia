/**
 * ROUTE MODEL — reads the app's React Router tree from source with the
 * TypeScript compiler API (an AST, not text matching).
 *
 * It follows the same structure React Router does:
 *  - nested <Route> elements, relative and absolute (`/x`) child paths;
 *  - pathless layout routes (no `path`, not `index`) that add nesting and
 *    guards but no URL segment;
 *  - index routes;
 *  - route trees kept in other modules (`{operatorRoutes}` inside <Routes>),
 *    followed through the import to the `export const operatorRoutes = (<Route…>)`;
 *  - guards: <RequireX> wrapping a route's element, inherited by every child, plus
 *    a layout that guards its own <Outlet/> (OperatorLayout renders
 *    <RequireOperator> around its content, so the route file never shows it);
 *  - component resolution through the lazy page registry down to the page file,
 *    and whether that file really exports what the route needs.
 *
 * Anything the model cannot understand is reported in `problems` rather than
 * skipped, so the checks built on it fail loudly instead of passing blind.
 *
 * The file system is injected (`read`), so the parser itself is unit-tested
 * against small in-memory projects (tests/route-model.test.ts).
 */
import ts from "typescript";
import { posix } from "node:path";

export type SourceReader = (absPath: string) => string | undefined;

export interface ComponentRef {
  /** Tag name as written in the route element. */
  name: string;
  /** Source file that defines it; undefined for npm packages. */
  file?: string;
  /** True when it comes from an npm package (Navigate, Suspense…). */
  external?: boolean;
  /** Export name the page file must provide ("default" or a named export). */
  exportName?: string;
}

export interface ModelRoute {
  /** Real URL pattern; null for a pathless layout route. */
  fullPath: string | null;
  rawPath: string | null;
  index: boolean;
  hasChildren: boolean;
  hasElement: boolean;
  /** Guards in force: inherited from parents + the element's own + the layout's own. */
  guards: string[];
  inheritedGuards: string[];
  ownGuards: string[];
  layoutGuards: string[];
  /** Capitalised, non-guard tags inside the element. */
  components: ComponentRef[];
  file: string;
  line: number;
  depth: number;
}

export interface RouteModel {
  routes: ModelRoute[];
  /** Direct children of <Routes>, in the order React Router sees them. */
  topLevel: ModelRoute[];
  /** Exports of the lazy page registry: name → source file it loads (if resolvable). */
  registry: Map<string, { file?: string; exportName?: string }>;
  /** Things the model could not understand or resolve. Must be empty. */
  problems: string[];
}

export interface ModelOptions {
  /** The file that renders <Routes> (src/main.tsx). */
  entry: string;
  /** Absolute path of the src directory ("@/x" resolves to src/x). */
  srcRoot: string;
  read: SourceReader;
  /** The lazy page registry module (src/routes/pages.ts). */
  registry?: string;
}

const GUARD = /^Require[A-Z]/;

/* ------------------------------ path helpers ------------------------------ */

export function normalisePath(p: string): string {
  const s = p.replace(/\/+/g, "/");
  return s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s || "/";
}

export function joinPath(parent: string, raw: string): string {
  return raw.startsWith("/") ? normalisePath(raw) : normalisePath(`${parent}/${raw}`);
}

/** Parameter names are cosmetic: `/x/:siteId` and `/x/:id` are the same URL pattern. */
export function routeKey(r: Pick<ModelRoute, "fullPath" | "index">): string | null {
  if (r.fullPath === null) return null;
  return r.fullPath.replace(/:[A-Za-z0-9_]+/g, ":") + (r.index ? " (index)" : "");
}

/** Segment-aware: "/report" covers "/report" and "/report/track", not "/reports". */
export function isUnder(prefix: string, path: string): boolean {
  const p = prefix.replace(/\/+$/, "");
  return path === p || path.startsWith(`${p}/`);
}

/* --------------------------------- builder -------------------------------- */

class Builder {
  private cache = new Map<string, ts.SourceFile | null>();
  readonly model: RouteModel = { routes: [], topLevel: [], registry: new Map(), problems: [] };

  private o: ModelOptions;
  constructor(o: ModelOptions) {
    this.o = o;
  }

  problem(file: string, node: ts.Node | undefined, msg: string) {
    const pos = node ? this.sf(file)?.getLineAndCharacterOfPosition(node.getStart()) : undefined;
    const where = pos ? `${file}:${pos.line + 1}` : file;
    this.model.problems.push(`${where} — ${msg}`);
  }

  sf(file: string): ts.SourceFile | null {
    if (this.cache.has(file)) return this.cache.get(file)!;
    const text = this.o.read(file);
    const sf =
      text === undefined
        ? null
        : ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    this.cache.set(file, sf);
    return sf;
  }

  resolveFile(spec: string, from: string): string | undefined {
    let base: string | undefined;
    if (spec.startsWith("@/")) base = posix.join(this.o.srcRoot, spec.slice(2));
    else if (spec.startsWith(".")) base = posix.join(posix.dirname(from), spec);
    if (base === undefined) return undefined; // npm package
    for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
      if (this.o.read(c) !== undefined && /\.(tsx?|jsx?)$/.test(c)) return c;
    }
    return undefined;
  }

  /* ---- module exports ---- */

  exportsOf(file: string): { names: Set<string>; star: boolean } {
    const names = new Set<string>();
    let star = false;
    const sf = this.sf(file);
    if (!sf) return { names, star };
    for (const st of sf.statements) {
      const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
      const exported = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      const isDefault = mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if (exported && (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st))) {
        names.add(isDefault ? "default" : st.name?.text ?? "default");
      } else if (exported && ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
      } else if (ts.isExportAssignment(st)) {
        names.add("default");
      } else if (ts.isExportDeclaration(st)) {
        if (!st.exportClause) star = true;
        else if (ts.isNamedExports(st.exportClause)) for (const e of st.exportClause.elements) names.add(e.name.text);
      }
    }
    return { names, star };
  }

  /* ---- lazy(() => import("x").then(m => ({ default: m.Name }))) ---- */

  lazyTarget(init: ts.Expression, file: string): { file?: string; exportName: string; problem?: string } | null {
    let e: ts.Expression = init;
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
    if (!(ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "lazy")) return null;
    const arg = e.arguments[0];
    if (!arg || !(ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) return { exportName: "default", problem: "lazy() argument is not a function" };
    let importCall: ts.CallExpression | undefined;
    let thenCb: ts.Expression | undefined;
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        if (n.expression.kind === ts.SyntaxKind.ImportKeyword) importCall = n;
        else if (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "then") {
          thenCb = n.arguments[0];
          visit(n.expression.expression);
          return;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(arg.body);
    const spec = importCall?.arguments[0];
    if (!spec || !ts.isStringLiteral(spec)) return { exportName: "default", problem: "lazy() has no static import(\"…\")" };
    let exportName = "default";
    if (thenCb && (ts.isArrowFunction(thenCb) || ts.isFunctionExpression(thenCb))) {
      const p = thenCb.parameters[0]?.name;
      if (p && ts.isIdentifier(p)) {
        const find = (n: ts.Node): string | undefined => {
          if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === p.text) return n.name.text;
          let r: string | undefined;
          ts.forEachChild(n, (c) => (r ??= find(c)));
          return r;
        };
        exportName = find(thenCb.body) ?? "default";
      }
    }
    return { file: this.resolveFile(spec.text, file), exportName };
  }

  checkProvides(file: string, exportName: string, from: string, at: ts.Node, label: string) {
    const ex = this.exportsOf(file);
    if (!ex.names.has(exportName) && !ex.star) {
      this.problem(from, at, `${label}: ${posix.relative(this.o.srcRoot, file)} does not export "${exportName}"`);
    }
  }

  /** Where does identifier `name` (as used in `file`) come from? */
  resolveIdentifier(name: string, file: string, depth = 0): ComponentRef {
    const sf = this.sf(file);
    const ref: ComponentRef = { name };
    if (!sf || depth > 6) return ref;
    // imported?
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause) continue;
      const spec = st.moduleSpecifier.text;
      let imported: string | undefined;
      const ic = st.importClause;
      if (ic.name?.text === name) imported = "default";
      if (ic.namedBindings && ts.isNamedImports(ic.namedBindings)) {
        for (const el of ic.namedBindings.elements) if (el.name.text === name) imported = (el.propertyName ?? el.name).text;
      }
      if (ic.namedBindings && ts.isNamespaceImport(ic.namedBindings) && ic.namedBindings.name.text === name) imported = "*";
      if (imported === undefined) continue;
      const target = this.resolveFile(spec, file);
      if (!target) {
        if (spec.startsWith("@/") || spec.startsWith(".")) this.problem(file, st, `import of ${name} from "${spec}" does not resolve to a file`);
        return { ...ref, external: true };
      }
      return this.followExport(name, target, imported, depth + 1, file, st);
    }
    // declared in this file?
    for (const st of sf.statements) {
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) {
            const lz = this.lazyTarget(d.initializer, file);
            if (lz) return { name, file: lz.file, exportName: lz.exportName };
            return { name, file };
          }
        }
      }
      if (ts.isFunctionDeclaration(st) && st.name?.text === name) return { name, file };
    }
    return ref; // not found: caller decides
  }

  /** Resolve `export <imported>` of `target`, following lazy() and re-exports. */
  followExport(local: string, target: string, imported: string, depth: number, from: string, at: ts.Node): ComponentRef {
    const sf = this.sf(target);
    if (!sf) return { name: local };
    if (imported === "*") return { name: local, file: target };
    for (const st of sf.statements) {
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === imported && d.initializer) {
            const lz = this.lazyTarget(d.initializer, target);
            if (lz) {
              if (lz.problem) this.problem(target, d, `${imported}: ${lz.problem}`);
              else if (!lz.file) this.problem(target, d, `${imported}: lazy() imports a file that does not exist`);
              else this.checkProvides(lz.file, lz.exportName, target, d, imported);
              return { name: local, file: lz.file, exportName: lz.exportName };
            }
            return { name: local, file: target, exportName: imported };
          }
        }
      }
      if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
        const names = st.exportClause && ts.isNamedExports(st.exportClause) ? st.exportClause.elements : [];
        for (const el of names) {
          if (el.name.text === imported) {
            const next = this.resolveFile(st.moduleSpecifier.text, target);
            if (next) return this.followExport(local, next, (el.propertyName ?? el.name).text, depth + 1, from, at);
          }
        }
      }
    }
    const ex = this.exportsOf(target);
    if (ex.names.has(imported) || ex.star) return { name: local, file: target, exportName: imported };
    this.problem(from, at, `${local} is imported from a module (${posix.relative(this.o.srcRoot, target)}) that does not export "${imported}"`);
    return { name: local, file: target, exportName: imported };
  }

  /* ---- layout guards: a <RequireX> that wraps the layout's <Outlet/> ---- */

  layoutGuards(file: string): string[] {
    const sf = this.sf(file);
    if (!sf) return [];
    const out: string[] = [];
    const hasOutlet = (n: ts.Node): boolean => {
      if ((ts.isJsxSelfClosingElement(n) && n.tagName.getText(sf) === "Outlet") || (ts.isJsxOpeningElement(n) && n.tagName.getText(sf) === "Outlet")) return true;
      return ts.forEachChild(n, (c) => (hasOutlet(c) ? true : undefined)) ?? false;
    };
    const visit = (n: ts.Node) => {
      if (ts.isJsxElement(n)) {
        const tag = n.openingElement.tagName.getText(sf);
        if (GUARD.test(tag) && hasOutlet(n)) out.push(tag);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
  }

  /* ---- routes ---- */

  /** Turn an `element={…}` expression into its guards (outermost first) and components. */
  analyseElement(expr: ts.Expression, file: string, owner: ts.Node): { guards: string[]; components: ComponentRef[] } {
    const sf = this.sf(file)!;
    let e = expr;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    const guards: string[] = [];
    const tags: string[] = [];
    const jsxChildren = (el: ts.JsxElement) => el.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces) && !(ts.isJsxExpression(c) && !c.expression));
    let cur: ts.Node = e;
    // peel guards that wrap exactly one child
    for (;;) {
      if (ts.isJsxElement(cur) && GUARD.test(cur.openingElement.tagName.getText(sf))) {
        guards.push(cur.openingElement.tagName.getText(sf));
        const kids = jsxChildren(cur);
        if (kids.length !== 1) {
          this.problem(file, cur, `${guards[guards.length - 1]} should wrap exactly one element`);
          break;
        }
        cur = kids[0];
        continue;
      }
      break;
    }
    const collect = (n: ts.Node) => {
      let tag: string | undefined;
      if (ts.isJsxSelfClosingElement(n)) tag = n.tagName.getText(sf);
      else if (ts.isJsxOpeningElement(n)) tag = n.tagName.getText(sf);
      if (tag && /^[A-Z]/.test(tag) && !GUARD.test(tag)) tags.push(tag.split(".")[0]);
      else if (tag && GUARD.test(tag)) this.problem(file, n, `${tag} is nested inside the element rather than wrapping it directly; the model cannot treat it as a route guard`);
      ts.forEachChild(n, collect);
    };
    if (!(ts.isJsxElement(cur) || ts.isJsxSelfClosingElement(cur) || ts.isJsxFragment(cur))) {
      this.problem(file, owner, "route element is not plain JSX");
      return { guards, components: [] };
    }
    collect(cur);
    const components = [...new Set(tags)].map((t) => {
      const ref = this.resolveIdentifier(t, file);
      if (!ref.file && !ref.external) this.problem(file, owner, `<${t}> is used in a route but is not imported or declared`);
      return ref;
    });
    return { guards, components };
  }

  parseChildren(children: readonly ts.JsxChild[], file: string, parentPath: string, inherited: string[], depth: number, parentHasChildren: { v: boolean }): void {
    const sf = this.sf(file)!;
    for (const c of children) {
      if (ts.isJsxText(c)) {
        if (c.text.trim()) this.problem(file, c, "text between routes");
      } else if (ts.isJsxExpression(c)) {
        if (!c.expression) continue; // {/* comment */}
        this.parseChildNode(c.expression, file, parentPath, inherited, depth, parentHasChildren);
      } else {
        this.parseChildNode(c, file, parentPath, inherited, depth, parentHasChildren);
      }
    }
    void sf;
  }

  parseChildNode(node: ts.Node, file: string, parentPath: string, inherited: string[], depth: number, parentHasChildren: { v: boolean }): void {
    const sf = this.sf(file)!;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (ts.isJsxFragment(node)) return this.parseChildren(node.children, file, parentPath, inherited, depth, parentHasChildren);
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
      const tag = ts.isJsxElement(node) ? node.openingElement.tagName.getText(sf) : node.tagName.getText(sf);
      if (tag !== "Route") return void this.problem(file, node, `<${tag}> inside a route list — only <Route> is understood here`);
      parentHasChildren.v = true;
      return void this.parseRoute(node, file, parentPath, inherited, depth);
    }
    if (ts.isIdentifier(node)) {
      const ref = this.resolveIdentifier(node.text, file);
      const target = ref.file;
      if (!target) return void this.problem(file, node, `route list entry {${node.text}} could not be resolved`);
      const tsf = this.sf(target);
      let init: ts.Expression | undefined;
      for (const st of tsf?.statements ?? []) {
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === (ref.exportName ?? node.text) && d.initializer) init = d.initializer;
      }
      if (!init) return void this.problem(file, node, `{${node.text}} is not a top-level JSX constant in ${posix.relative(this.o.srcRoot, target)}`);
      return this.parseChildNode(init, target, parentPath, inherited, depth, parentHasChildren);
    }
    this.problem(file, node, "unsupported route list entry (expected <Route>, a fragment, or an imported JSX constant)");
  }

  parseRoute(el: ts.JsxElement | ts.JsxSelfClosingElement, file: string, parentPath: string, inherited: string[], depth: number): void {
    const sf = this.sf(file)!;
    const attrs = (ts.isJsxElement(el) ? el.openingElement : el).attributes.properties;
    let rawPath: string | null = null;
    let index = false;
    let element: ts.Expression | undefined;
    let componentAttr: string | undefined;
    for (const a of attrs) {
      if (ts.isJsxSpreadAttribute(a)) {
        this.problem(file, a, "spread attributes on <Route> are not understood");
        continue;
      }
      const n = a.name.getText(sf);
      const init = a.initializer;
      if (n === "path") {
        if (init && ts.isStringLiteral(init)) rawPath = init.text;
        else if (init && ts.isJsxExpression(init) && init.expression && (ts.isStringLiteral(init.expression) || ts.isNoSubstitutionTemplateLiteral(init.expression))) rawPath = init.expression.text;
        else this.problem(file, a, "route path is not a plain string");
      } else if (n === "index") index = true;
      else if (n === "element" && init && ts.isJsxExpression(init) && init.expression) element = init.expression;
      else if (n === "Component" && init && ts.isJsxExpression(init) && init.expression && ts.isIdentifier(init.expression)) componentAttr = init.expression.text;
    }
    const pathless = rawPath === null && !index;
    const fullPath = index ? parentPath || "/" : rawPath !== null ? joinPath(parentPath, rawPath) : null;
    let ownGuards: string[] = [];
    let components: ComponentRef[] = [];
    if (element) {
      const a = this.analyseElement(element, file, el);
      ownGuards = a.guards;
      components = a.components;
    } else if (componentAttr) {
      const ref = this.resolveIdentifier(componentAttr, file);
      if (!ref.file && !ref.external) this.problem(file, el, `<${componentAttr}> is not imported or declared`);
      components = [ref];
    }
    const layoutGuards: string[] = [];
    for (const c of components) if (c.file) for (const g of this.layoutGuards(c.file)) if (!layoutGuards.includes(g)) layoutGuards.push(g);
    const route: ModelRoute = {
      fullPath,
      rawPath,
      index,
      hasChildren: false,
      hasElement: !!element || !!componentAttr,
      guards: [...inherited, ...ownGuards, ...layoutGuards],
      inheritedGuards: inherited,
      ownGuards,
      layoutGuards,
      components,
      file,
      line: sf.getLineAndCharacterOfPosition(el.getStart()).line + 1,
      depth,
    };
    this.model.routes.push(route);
    if (depth === 0) this.model.topLevel.push(route);
    if (ts.isJsxElement(el)) {
      const flag = { v: false };
      this.parseChildren(el.children, file, pathless ? parentPath : fullPath ?? parentPath, route.guards, depth + 1, flag);
      route.hasChildren = flag.v;
    }
  }

  build(): RouteModel {
    const { entry, registry } = this.o;
    const sf = this.sf(entry);
    if (!sf) {
      this.model.problems.push(`entry file ${entry} not found`);
      return this.model;
    }
    if (registry) {
      const rsf = this.sf(registry);
      for (const st of rsf?.statements ?? []) {
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer) continue;
          const lz = this.lazyTarget(d.initializer, registry);
          if (!lz) continue;
          this.model.registry.set(d.name.text, { file: lz.file, exportName: lz.exportName });
          if (lz.problem) this.problem(registry, d, `${d.name.text}: ${lz.problem}`);
          else if (!lz.file) this.problem(registry, d, `${d.name.text}: lazy() imports a file that does not exist`);
          else this.checkProvides(lz.file, lz.exportName, registry, d, d.name.text);
        }
      }
    }
    const routesEls: (ts.JsxElement)[] = [];
    const find = (n: ts.Node) => {
      if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === "Routes") routesEls.push(n);
      ts.forEachChild(n, find);
    };
    find(sf);
    if (routesEls.length !== 1) {
      this.model.problems.push(`${entry}: expected exactly one <Routes>, found ${routesEls.length}`);
      return this.model;
    }
    this.parseChildren(routesEls[0].children, entry, "", [], 0, { v: false });
    this.model.problems = [...new Set(this.model.problems)];
    return this.model;
  }
}

export function buildRouteModel(o: ModelOptions): RouteModel {
  return new Builder(o).build();
}

/** Does `file` really export `exportName`? (used to prove a routed page exists) */
export function moduleProvides(o: ModelOptions, file: string, exportName: string): boolean {
  const b = new Builder(o);
  const ex = b.exportsOf(file);
  return ex.names.has(exportName) || ex.star;
}

import { getLineInfo, parse, } from "acorn";
import MagicString from "magic-string";
import { parseFragment } from "parse5";
import { compiledSSRKey } from "./compiled-output.js";
export class UnsupportedSSRSource extends SyntaxError {
}
export class UnsupportedClientSource extends SyntaxError {
}
export async function compileClient(source, { entries, filename }) {
    if (!entries.length || new Set(entries).size !== entries.length) {
        throw new TypeError("Hydro client compilation requires unique entry names");
    }
    const ast = parse(source, { ecmaVersion: "latest", sourceType: "module" });
    const magic = new MagicString(source);
    const factoryImports = ast.body.flatMap((statement) => statement.type === "ImportDeclaration" &&
        statement.source.value === "hydro-js"
        ? statement.specifiers
            .filter((specifier) => specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "h")
            .map((specifier) => specifier.local.name)
        : []);
    const factory = factoryImports.length === 1 ? factoryImports[0] : undefined;
    function unsupported(node, reason) {
        const { line, column } = getLineInfo(source, node.start);
        throw new UnsupportedClientSource(`${filename ?? "Hydro client"}:${line}:${column + 1}: unsupported ${reason}`);
    }
    if (!factory)
        unsupported(ast, 'factory (expected one named h import from "hydro-js")');
    let prefix = "__hydroClient";
    while (source.includes(prefix))
        prefix += "_";
    const prelude = [
        `import { createCompiledTemplate as ${prefix}Template, bindCompiledValue as ${prefix}Bind } from "hydro-js";`,
    ];
    const declarations = new Map(ast.body.flatMap((statement) => {
        const declaration = statement.type === "ExportNamedDeclaration"
            ? statement.declaration
            : statement;
        return declaration?.type === "FunctionDeclaration" && declaration.id
            ? [[declaration.id.name, declaration]]
            : [];
    }));
    for (const [entryIndex, entry] of entries.entries()) {
        const declaration = declarations.get(entry);
        if (!declaration || declaration.async || declaration.generator) {
            unsupported(declaration ?? ast, `component ${entry} (expected a named synchronous function)`);
        }
        function checkBinding(node) {
            if (node.type === "Identifier") {
                if (node.name === factory)
                    unsupported(node, "binding shadows the Hydro factory");
            }
            else if (node.type === "ObjectPattern") {
                for (const property of node.properties) {
                    if (property.type !== "Property")
                        unsupported(property, "rest parameter");
                    checkBinding(property.value);
                }
            }
            else {
                unsupported(node, "parameter or local binding");
            }
        }
        declaration.params.forEach(checkBinding);
        const statements = declaration.body.body;
        const returned = statements.at(-1);
        if (returned?.type !== "ReturnStatement" || !returned.argument) {
            unsupported(declaration, "component body (expected a final return)");
        }
        for (const statement of statements.slice(0, -1)) {
            if (statement.type !== "VariableDeclaration" ||
                statement.kind !== "const") {
                unsupported(statement, "component statement (expected const)");
            }
            statement.declarations.forEach(({ id }) => checkBinding(id));
        }
        const bindings = [];
        let hasHoistedText = false;
        function value(node, event = false) {
            switch (node.type) {
                case "Identifier":
                case "Literal":
                    break;
                case "MemberExpression":
                    value(node.object);
                    if (node.computed)
                        value(node.property);
                    break;
                case "ArrowFunctionExpression":
                case "FunctionExpression":
                    if (!event)
                        unsupported(node, "function-valued text or attribute");
                    break;
                case "UnaryExpression":
                    if (node.operator === "delete")
                        unsupported(node, "mutation");
                    value(node.argument);
                    break;
                case "BinaryExpression":
                case "LogicalExpression":
                    value(node.left);
                    value(node.right);
                    break;
                case "ConditionalExpression":
                    value(node.test);
                    value(node.consequent, event);
                    value(node.alternate, event);
                    break;
                case "TemplateLiteral":
                    node.expressions.forEach((expression) => value(expression));
                    break;
                default:
                    unsupported(node, "binding expression");
            }
            return source.slice(node.start, node.end);
        }
        function element(node, path, hoistText) {
            if (node.type !== "CallExpression" ||
                node.callee.type !== "Identifier" ||
                node.callee.name !== factory) {
                unsupported(node, "element (expected a static h call)");
            }
            const [tag, props, ...children] = node.arguments;
            if (tag?.type !== "Literal" ||
                typeof tag.value !== "string" ||
                (!tags.has(tag.value) && !voidTags.has(tag.value))) {
                unsupported(node, "element tag");
            }
            let attributes = "";
            if (!(props?.type === "Literal" && props.value === null)) {
                if (props?.type !== "ObjectExpression")
                    unsupported(props ?? node, "props");
                const seen = new Set();
                for (const prop of props.properties) {
                    if (prop.type !== "Property" ||
                        prop.computed ||
                        prop.method ||
                        prop.kind !== "init") {
                        unsupported(prop, "prop syntax");
                    }
                    const name = prop.key.type === "Identifier"
                        ? prop.key.name
                        : prop.key.type === "Literal"
                            ? prop.key.value
                            : undefined;
                    if (typeof name !== "string" || seen.has(name))
                        unsupported(prop, "prop name");
                    seen.add(name);
                    const event = /^on[a-z]+$/.test(name);
                    if (!event && name !== "bind" && !attrKind(tag.value, name)) {
                        unsupported(prop, `prop ${name}`);
                    }
                    if (!event &&
                        name !== "bind" &&
                        prop.value.type === "Literal" &&
                        (typeof prop.value.value !== "string" ||
                            !/[\r\0]/.test(prop.value.value))) {
                        const kind = attrKind(tag.value, name);
                        const propValue = prop.value.value;
                        if (kind === "button-type" &&
                            (typeof propValue !== "string" ||
                                !buttonTypes.includes(propValue))) {
                            unsupported(prop.value, "button.type (expected button, submit, or reset)");
                        }
                        if (kind === "input-type" &&
                            (typeof propValue !== "string" ||
                                propValue !== propValue.toLowerCase())) {
                            unsupported(prop.value, "input.type (expected a lowercase string)");
                        }
                        if (typeof propValue === "string") {
                            if (kind === "hidden" && propValue === "until-found") {
                                attributes += ' hidden="until-found"';
                            }
                            else if (kind === "boolean" || kind === "hidden") {
                                if (propValue)
                                    attributes += ` ${name}=""`;
                            }
                            else {
                                attributes += ` ${name}="${escapeStaticAttribute(propValue)}"`;
                            }
                        }
                        else if (propValue === null ||
                            typeof propValue === "boolean" ||
                            typeof propValue === "number") {
                            const html = staticAttribute(name, kind, propValue);
                            if (html === undefined) {
                                unsupported(prop.value, `nullish ${name} (not portable across Hydro DOM backends)`);
                            }
                            attributes += html;
                        }
                        else {
                            unsupported(prop.value, `${name} value (expected a string, number, boolean or null)`);
                        }
                    }
                    else {
                        bindings.push({
                            path,
                            attribute: name,
                            value: value(prop.value, event),
                        });
                    }
                }
            }
            const childShapes = [];
            let childMarkup = "";
            children.forEach((child, index) => {
                const childPath = [...path, index];
                if (child.type === "CallExpression") {
                    const compiled = element(child, childPath, hoistText);
                    childShapes.push(compiled.shape);
                    childMarkup += compiled.markup;
                    return;
                }
                if (childShapes.at(-1) && !childShapes.at(-1).tag) {
                    unsupported(child, "adjacent text children (wrap them in an element)");
                }
                if (hoistText &&
                    child.type === "Literal" &&
                    typeof child.value === "string" &&
                    child.value !== "" &&
                    !/[\r\0]/.test(child.value) &&
                    !(index === 0 &&
                        (tag.value === "pre" || tag.value === "textarea") &&
                        child.value.startsWith("\n"))) {
                    childShapes.push({ text: child.value, children: [] });
                    hasHoistedText = true;
                    childMarkup += escapeStaticText(child.value);
                    return;
                }
                childShapes.push({ children: [] });
                bindings.push({ path: childPath, value: value(child) });
                childMarkup += " ";
            });
            if (voidTags.has(tag.value) && children.length) {
                unsupported(node, `children on void element ${tag.value}`);
            }
            return {
                markup: voidTags.has(tag.value)
                    ? `<${tag.value}${attributes}>`
                    : `<${tag.value}${attributes}>${childMarkup}</${tag.value}>`,
                shape: { tag: tag.value, children: childShapes },
            };
        }
        function checkShape(node, expected) {
            if (!expected.tag) {
                if (node.nodeName !== "#text")
                    unsupported(returned, "HTML parser changes a text slot");
                if (expected.text !== undefined &&
                    (!("value" in node) || node.value !== expected.text)) {
                    unsupported(returned, "HTML parser changes literal text");
                }
            }
            else if (!("tagName" in node) ||
                node.tagName !== expected.tag ||
                node.childNodes.length !== expected.children.length) {
                unsupported(returned, "HTML nesting changes the compiled DOM structure");
            }
            else {
                node.childNodes.forEach((child, index) => checkShape(child, expected.children[index]));
            }
        }
        function renderSkeleton(expression, hoistText) {
            const { markup, shape } = element(expression, [], hoistText);
            const fragment = parseFragment(markup);
            if (fragment.childNodes.length !== 1)
                unsupported(returned, "HTML root");
            checkShape(fragment.childNodes[0], shape);
            return markup;
        }
        let markup;
        try {
            markup = renderSkeleton(returned.argument, true);
        }
        catch (error) {
            if (!hasHoistedText ||
                !(error instanceof UnsupportedClientSource)) {
                throw error;
            }
            bindings.length = 0;
            markup = renderSkeleton(returned.argument, false);
        }
        const nodes = new Map([["", "root"]]);
        const previousSiblings = new Map();
        const setup = [];
        function reference(path) {
            const key = path.join(".");
            const known = nodes.get(key);
            if (known)
                return known;
            const parentPath = path.slice(0, -1);
            const parent = reference(parentPath);
            const parentKey = parentPath.join(".");
            const index = path.at(-1);
            const previous = previousSiblings.get(parentKey);
            const start = previous && previous.index < index
                ? previous
                : { index: 0, name: `${parent}.firstChild` };
            const name = `node${nodes.size}`;
            nodes.set(key, name);
            previousSiblings.set(parentKey, { index, name });
            setup.push(`const ${name} = ${start.name}${".nextSibling".repeat(index - start.index)};`);
            return name;
        }
        const assignments = bindings.map((binding, index) => `${prefix}Bind(${reference(binding.path)}, values[${index}]${binding.attribute ? `, ${JSON.stringify(binding.attribute)}` : ""});`);
        const template = `${prefix}${entryIndex}`;
        prelude.push(`const ${template} = ${prefix}Template(${JSON.stringify(markup)}, (root, values) => {
${[...setup, ...assignments].join("\n")}
});`);
        magic.overwrite(returned.argument.start, returned.argument.end, `${template}([${bindings.map(({ value }) => value).join(", ")}])`);
    }
    const firstStatement = ast.body.find((statement) => statement.type !== "ExpressionStatement" ||
        statement.directive === undefined);
    magic.appendLeft(firstStatement.start, `${prelude.join("\n")}\n`);
    return magic.toString();
}
const tags = new Set(("a abbr address article aside audio b bdi bdo blockquote button canvas caption cite code " +
    "colgroup data datalist dd del details dfn dialog div dl dt em fieldset figcaption figure " +
    "footer form h1 h2 h3 h4 h5 h6 header hgroup i ins kbd label legend li main map mark menu " +
    "meter nav object ol optgroup option output p picture pre progress q rp rt ruby s samp " +
    "search section select slot small span strong sub summary sup table tbody td th thead " +
    "tfoot time tr u ul var video").split(" "));
const voidTags = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const booleanAttrs = ("allowfullscreen alpha async autofocus autoplay checked controls default defer disabled " +
    "formnovalidate inert ismap itemscope loop multiple muted nomodule novalidate " +
    "open playsinline readonly required reversed selected").split(" ");
const reflectedAttrs = {
    a: ["href", "rel", "target"],
    audio: ["src"],
    button: ["name"],
    embed: ["src", "type"],
    form: ["action", "name", "target"],
    img: ["alt", "src"],
    input: [
        "autocomplete",
        "autocapitalize",
        "autocorrect",
        "name",
        "placeholder",
    ],
    link: ["href", "rel"],
    meta: ["content", "name"],
    select: ["name"],
    source: ["src", "type"],
    video: ["src"],
};
const commonAttrs = Object.fromEntries([
    ...booleanAttrs.map((name) => [name, "boolean"]),
    ["class", "attribute"],
    ["draggable", "attribute"],
    ["hidden", "hidden"],
    ["id", "property"],
    ["spellcheck", "attribute"],
    ["title", "property"],
    ["role", "non-nullish"],
    ["slot", "non-nullish"],
]);
const elementAttrs = Object.fromEntries([
    ...Object.entries(reflectedAttrs).flatMap(([tag, names]) => names.map((name) => [`${tag}.${name}`, "property"])),
    ["button.type", "button-type"],
    ["input.type", "input-type"],
    ["slot.name", "non-nullish"],
    ["video.poster", "non-nullish"],
]);
const buttonTypes = ["button", "submit", "reset"];
const dataAriaAttr = /^(?:data|aria)-[a-z][a-z0-9-]*$/;
const eventAttr = /^on[a-z]/i;
const shadowFlags = new Set([
    "shadowrootclonable",
    "shadowrootcustomelementregistry",
    "shadowrootdelegatesfocus",
    "shadowrootserializable",
]);
function attrKind(tag, name) {
    if (Object.hasOwn(commonAttrs, name))
        return commonAttrs[name];
    if (dataAriaAttr.test(name))
        return "attribute";
    const key = `${tag}.${name}`;
    if (Object.hasOwn(elementAttrs, key))
        return elementAttrs[key];
}
const customTag = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
const namePattern = /^[a-zA-Z_]\w*$/;
const comparison = new Set(["===", "!==", "<", "<=", ">", ">="]);
const runtimeGlobals = new Set([
    "Array",
    "Object",
    "String",
    "Symbol",
    "TypeError",
]);
const textPattern = /[&<>\u00a0]/g;
const attrPattern = /[&<>"\u00a0]/g;
const entities = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "\u00a0": "&nbsp;",
};
// A global-regex test() loop lets the regex engine skip clean runs; it measured faster than a charCodeAt scan.
function escapeHelper(name, pattern) {
    return `const ${name}Pattern = ${pattern};
function ${name}(value) {
  if (typeof value !== "string") return $string(value);
  const pattern = ${name}Pattern;
  pattern.lastIndex = 0;
  if (!pattern.test(value)) return value;
  let escaped = "";
  let last = 0;
  do {
    const index = pattern.lastIndex - 1;
    let entity;
    switch (value.charCodeAt(index)) {
      case 38: entity = "&amp;"; break;
      case 60: entity = "&lt;"; break;
      case 62: entity = "&gt;"; break;
      case 160: entity = "&nbsp;"; break;
      default: entity = "&quot;";
    }
    escaped += value.slice(last, index) + entity;
    last = index + 1;
  } while (pattern.test(value));
  return escaped + value.slice(last);
}`;
}
// Runtime helpers are emitted on demand: a module only gets those its generated code references.
const helpers = {
    $isArray: { code: "const $isArray = Array.isArray;" },
    $string: {
        code: `function $string(value) {
  if (typeof value === "string") return value;
  if (value == null || typeof value === "number" || typeof value === "boolean") return String(value);
  throw new TypeError("Compiled Hydro SSR values must be strings, numbers, booleans, null or undefined");
}`,
    },
    $html: {
        code: 'const $html = Symbol.for("hydro-js-integrations/compiled-child-html");',
    },
    $rendered: {
        code: `function $rendered(value) {
  return { [$html]: value };
}`,
        needs: ["$html"],
    },
    $children: {
        code: `function $children(values) {
  if (!Array.isArray(values)) values = [values];
  let markup = "";
  for (let index = 0; index < values.length; index++) {
    if (!(index in values)) throw new TypeError("Compiled Hydro SSR child lists must be dense arrays");
    const value = values[index];
    markup += $isArray(value) ? $children(value)
      : value && typeof value === "object" && $html in value
        ? value[$html]
        : $escape(value);
  }
  return markup;
}`,
        needs: ["$isArray", "$html", "$escape"],
    },
    $escape: { code: escapeHelper("$escape", textPattern), needs: ["$string"] },
    $escapeAttribute: {
        code: escapeHelper("$escapeAttribute", attrPattern),
        needs: ["$string"],
    },
    $optionalAttribute: {
        code: `function $optionalAttribute(prefix, value) {
  return value == null ? "" : prefix + $escapeAttribute(value) + '"';
}`,
        needs: ["$escapeAttribute"],
    },
    $attribute: {
        code: `function $attribute(name, value, kind) {
  if (kind === "hidden" && value === "until-found") return ' hidden="until-found"';
  if (kind === "boolean" || kind === "hidden") {
    $string(value);
    return value ? ' ' + name + '=""' : "";
  }
  if (value == null) {
    if (kind === "attribute") return "";
    if (kind === "non-nullish") throw new TypeError("Nullish " + name + " is not portable across Hydro DOM backends");
  }
  if (kind === "button-type" && !${JSON.stringify(buttonTypes)}.includes(value)) {
    throw new TypeError("Compiled Hydro SSR button.type must be button, submit, or reset");
  }
  if (kind === "input-type" && (typeof value !== "string" || value !== value.toLowerCase())) {
    throw new TypeError("Compiled Hydro SSR input.type must be a lowercase string");
  }
  return ' ' + name + '="' + $escapeAttribute(value) + '"';
}`,
        needs: ["$string", "$escapeAttribute"],
    },
    $attributes: {
        code: `const $commonAttrs = ${JSON.stringify(commonAttrs)};
const $elementAttrs = ${JSON.stringify(elementAttrs)};
const $eventAttr = ${eventAttr};
const $dataAriaAttr = ${dataAriaAttr};
function $attributes(tag, props) {
  let html = "";
  for (const name of Object.keys(props)) {
    const value = props[name];
    if ($eventAttr.test(name)) continue;
    const key = tag + "." + name;
    const kind = Object.hasOwn($commonAttrs, name) ? $commonAttrs[name]
      : $dataAriaAttr.test(name) ? "attribute"
      : Object.hasOwn($elementAttrs, key) ? $elementAttrs[key]
      : null;
    if (!kind) throw new TypeError("Unsupported compiled Hydro SSR attribute " + name);
    html += $attribute(name, value, kind);
  }
  return html;
}
`,
        needs: ["$attribute"],
    },
    $childMarkup: {
        code: `function $childMarkup(value) {
  if (typeof value !== "string") throw new TypeError("Compiled Hydro SSR child components must return synchronous HTML");
  return value;
}`,
    },
};
const helperNames = Object.keys(helpers);
function isWordCode(code) {
    return ((code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        code === 95 ||
        (code >= 97 && code <= 122));
}
function referencesHelper(code, name) {
    for (let index = code.indexOf(name); index !== -1; index = code.indexOf(name, index + 1)) {
        if (!isWordCode(code.charCodeAt(index + name.length)))
            return true;
    }
    return false;
}
function runtimePrelude(codes) {
    const used = new Set();
    const use = (name) => {
        if (used.has(name))
            return;
        used.add(name);
        helpers[name].needs?.forEach(use);
    };
    for (const code of codes) {
        for (const name of helperNames) {
            if (!used.has(name) && referencesHelper(code, name))
                use(name);
        }
    }
    return Object.entries(helpers)
        .filter(([name]) => used.has(name))
        .map(([, { code }]) => `${code}\n`)
        .join("");
}
function isString(node, value) {
    return node?.type === "Literal" && node.value === value;
}
// Literals that render verbatim through $string(), so they need neither escaping nor a runtime call.
function primitive(node, bindings) {
    if (node.type === "Identifier") {
        return node.name === "undefined" && !bindings.has("undefined")
            ? { value: undefined }
            : undefined;
    }
    if (node.type !== "Literal")
        return undefined;
    const { value } = node;
    if (typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)) ||
        (value === null && node.raw === "null")) {
        return { value };
    }
}
// Mirrors $attribute() for primitive values; undefined keeps the runtime call (and its runtime errors).
function staticAttribute(name, kind, value) {
    if (kind === "boolean" || kind === "hidden")
        return value ? ` ${name}=""` : "";
    if (value == null) {
        if (kind === "attribute")
            return "";
        if (kind === "non-nullish")
            return undefined;
    }
    if (kind === "button-type" || kind === "input-type")
        return undefined;
    return ` ${name}="${value}"`;
}
function escapeStaticText(value) {
    return value.replace(textPattern, (character) => entities[character]);
}
function escapeStaticAttribute(value) {
    return value.replace(attrPattern, (character) => entities[character]);
}
function joinMarkup(pieces) {
    const terms = [];
    let text = "";
    for (const piece of pieces) {
        if (typeof piece === "string")
            text += piece;
        else {
            if (text)
                terms.push(JSON.stringify(text));
            text = "";
            terms.push(piece.code);
        }
    }
    if (text)
        terms.push(JSON.stringify(text));
    return terms.join(" + ") || '""';
}
export function compileSSR(source, options) {
    return compileSSRModule(source, options, { sourceMap: false }).code;
}
export function compileSSRModule(source, { entries, filename, dataHelpers }, { jsx = false, onlyExports = false, sourceMap = true } = {}) {
    if (!entries.length || new Set(entries).size !== entries.length) {
        throw new TypeError("Hydro SSR compilation requires unique entry names");
    }
    const { body } = parse(source, {
        ecmaVersion: "latest",
        sourceType: "module",
    });
    const declarations = new Map();
    const compiled = new Map();
    const moduleBindings = new Set();
    const exported = new Map();
    const constants = new Map();
    const preservedImports = new Set();
    const componentImports = new Set();
    const helperImports = new Set();
    const jsxFileNames = new Set();
    let importedFactory;
    function unsupported(node, reason) {
        const position = node && getLineInfo(source, node.start);
        const location = position ? `:${position.line}:${position.column + 1}` : "";
        throw new UnsupportedSSRSource(`${filename ?? "Hydro SSR"}${location}: unsupported ${reason}`);
    }
    function concatenate(pieces) {
        for (const piece of pieces) {
            if (typeof piece !== "string" && piece.boundary) {
                unsupported(piece.boundary, "await in a conditional or mapped child");
            }
        }
        return joinMarkup(pieces);
    }
    function branchCode(emit, node, context) {
        const pieces = [];
        emit(node, context, pieces);
        return concatenate(pieces);
    }
    function childCode(node, context) {
        return branchCode(child, node, context);
    }
    function streamMarkup(pieces) {
        const statements = [];
        let start = 0;
        for (const [index, piece] of pieces.entries()) {
            if (typeof piece === "string" || !piece.boundary)
                continue;
            if (index > start) {
                statements.push(`yield ${joinMarkup(pieces.slice(start, index))};`);
            }
            start = index;
        }
        if (start < pieces.length) {
            statements.push(`yield ${joinMarkup(pieces.slice(start))};`);
        }
        return statements.map((statement) => `  ${statement}`).join("\n");
    }
    function binding(node) {
        if (node?.type !== "Identifier" || !namePattern.test(node.name)) {
            unsupported(node, "binding");
        }
        return node.name;
    }
    function dataBinding(node, names, childBindings) {
        if (node.type === "ObjectPattern") {
            const properties = node.properties.map((prop) => {
                if (prop.type !== "Property" || prop.computed) {
                    unsupported(prop, "destructured prop");
                }
                const key = prop.key.type === "Identifier"
                    ? prop.key.name
                    : prop.key.type === "Literal" && typeof prop.key.value === "string"
                        ? prop.key.value
                        : unsupported(prop.key, "destructured prop name");
                const value = dataBinding(prop.value, names, childBindings);
                if (key === "children" && prop.value.type === "Identifier") {
                    childBindings?.add(prop.value.name);
                }
                return `${JSON.stringify(key)}: ${value}`;
            });
            return `{ ${properties.join(", ")} }`;
        }
        const name = binding(node);
        if (name === "h" || name === "template" || name === importedFactory) {
            unsupported(node, "data binding shadows a renderer intrinsic");
        }
        if (names === moduleBindings && runtimeGlobals.has(name)) {
            unsupported(node, "module binding shadows a renderer built-in");
        }
        names.add(name);
        return name;
    }
    function declarationOf(statement) {
        return statement.type === "ExportNamedDeclaration" ||
            statement.type === "ExportDefaultDeclaration"
            ? statement.declaration
            : statement;
    }
    function defineConstants(node, context) {
        if (node.kind !== "const") {
            unsupported(node, "variable declaration (expected const)");
        }
        const values = node.declarations.map(({ id, init }) => {
            if (!init)
                unsupported(id, "uninitialized constant");
            const value = valueCode(init, context);
            return `${dataBinding(id, context.bindings)} = ${value}`;
        });
        return `const ${values.join(", ")};`;
    }
    function preserveImport(statement) {
        const source = statement.source.value;
        if (typeof source !== "string" ||
            statement.attributes.length ||
            !statement.specifiers.length)
            return false;
        const queryIndex = source.indexOf("?");
        const query = queryIndex < 0 ? null : new URLSearchParams(source.slice(queryIndex + 1));
        const selected = /^\.\.?\//.test(source) && !query?.has("fallback")
            ? query?.get("hydro-ssr")
            : null;
        const allowed = selected?.split(",") ??
            (dataHelpers && Object.hasOwn(dataHelpers, source)
                ? dataHelpers[source]
                : undefined);
        if (!allowed)
            return false;
        const imports = selected ? componentImports : helperImports;
        for (const specifier of statement.specifiers) {
            const name = specifier.type === "ImportDefaultSpecifier"
                ? "default"
                : specifier.type === "ImportSpecifier" &&
                    specifier.imported.type === "Identifier"
                    ? specifier.imported.name
                    : null;
            if (!name || !allowed.includes(name)) {
                unsupported(specifier, "import binding");
            }
            const local = binding(specifier.local);
            if (local === "h" || local === "template") {
                unsupported(specifier, "import binding shadows a renderer intrinsic");
            }
            if (runtimeGlobals.has(local)) {
                unsupported(specifier, "import binding shadows a renderer built-in");
            }
            imports.add(local);
        }
        preservedImports.add(statement);
        return true;
    }
    for (const statement of body) {
        if (statement.type === "EmptyStatement")
            continue;
        if (jsx &&
            statement.type === "VariableDeclaration" &&
            statement.kind === "var" &&
            statement.declarations.every(({ id, init }) => id.type === "Identifier" &&
                /^_jsxFileName\d*$/.test(id.name) &&
                init?.type === "Literal" &&
                typeof init.value === "string")) {
            for (const { id } of statement.declarations) {
                jsxFileNames.add(binding(id));
            }
            continue;
        }
        if (statement.type === "ImportDeclaration") {
            if (statement.source.value !== "hydro-js" && preserveImport(statement)) {
                continue;
            }
            const [specifier] = statement.specifiers;
            if (importedFactory !== undefined ||
                statement.source.value !== "hydro-js" ||
                statement.attributes.length !== 0 ||
                statement.specifiers.length !== 1 ||
                specifier.type !== "ImportSpecifier" ||
                specifier.imported.type !== "Identifier" ||
                specifier.imported.name !== "h") {
                unsupported(statement, 'import (expected a named h import from "hydro-js")');
            }
            importedFactory = binding(specifier.local);
            if (importedFactory === "template") {
                unsupported(specifier, "factory name");
            }
            continue;
        }
        if (statement.type === "ExportNamedDeclaration" &&
            !statement.declaration &&
            !statement.source) {
            for (const specifier of statement.specifiers) {
                if (specifier.local.type !== "Identifier" ||
                    specifier.exported.type !== "Identifier") {
                    unsupported(specifier, "export name");
                }
                exported.set(specifier.exported.name, specifier.local.name);
            }
            continue;
        }
        const node = declarationOf(statement);
        if (statement.type === "ExportDefaultDeclaration" &&
            node?.type === "Identifier") {
            exported.set("default", node.name);
            continue;
        }
        if (node?.type === "VariableDeclaration" && node.kind === "const") {
            constants.set(statement, defineConstants(node, { bindings: moduleBindings, template: false }));
            continue;
        }
        if (node?.type !== "FunctionDeclaration") {
            unsupported(statement, "module statement");
        }
        if (!node.id)
            unsupported(node, "anonymous component declaration");
        const name = binding(node.id);
        if (name === "h" || name === "template") {
            unsupported(node, "component name");
        }
        declarations.set(name, node);
        if (statement.type === "ExportDefaultDeclaration") {
            exported.set("default", name);
        }
        else if (statement.type === "ExportNamedDeclaration") {
            exported.set(name, name);
        }
    }
    if (jsx)
        importedFactory ??= "h";
    function isJSXMetadata(name, value) {
        if (!jsx)
            return false;
        if (name === "__self")
            return value.type === "ThisExpression";
        return (name === "__source" &&
            value.type === "ObjectExpression" &&
            value.properties.every((prop) => {
                if (prop.type !== "Property" ||
                    prop.computed ||
                    prop.kind !== "init" ||
                    prop.method ||
                    prop.key.type !== "Identifier")
                    return false;
                if (prop.key.name === "fileName") {
                    return ((prop.value.type === "Identifier" &&
                        jsxFileNames.has(prop.value.name)) ||
                        (prop.value.type === "Literal" &&
                            typeof prop.value.value === "string"));
                }
                return ((prop.key.name === "lineNumber" ||
                    prop.key.name === "columnNumber") &&
                    prop.value.type === "Literal" &&
                    typeof prop.value.value === "number");
            }));
    }
    function valueCode(node, context) {
        const { bindings } = context;
        if (node.type === "Literal") {
            if (node.value === null ||
                typeof node.value === "string" ||
                typeof node.value === "boolean") {
                return JSON.stringify(node.value);
            }
            if (typeof node.value === "number" && Number.isFinite(node.value)) {
                return `(${node.value})`;
            }
        }
        if (node.type === "UnaryExpression" &&
            (node.operator === "-" || node.operator === "+") &&
            node.argument.type === "Literal" &&
            typeof node.argument.value === "number") {
            return `(${node.operator}${valueCode(node.argument, context)})`;
        }
        if (node.type === "UnaryExpression" &&
            (node.operator === "!" || node.operator === "typeof")) {
            return `(${node.operator} ${valueCode(node.argument, context)})`;
        }
        if ((node.type === "BinaryExpression" && comparison.has(node.operator)) ||
            node.type === "LogicalExpression") {
            return `(${valueCode(node.left, context)} ${node.operator} ${valueCode(node.right, context)})`;
        }
        if (node.type === "ConditionalExpression") {
            return `(${valueCode(node.test, context)} ? ${valueCode(node.consequent, context)} : ${valueCode(node.alternate, context)})`;
        }
        if (node.type === "ObjectExpression") {
            return `({ ${node.properties
                .map((prop) => {
                if (prop.type === "SpreadElement") {
                    return `...${valueCode(prop.argument, context)}`;
                }
                if (prop.type !== "Property" ||
                    prop.computed ||
                    prop.method ||
                    prop.kind !== "init") {
                    unsupported(prop, "object expression property");
                }
                const key = prop.key.type === "Identifier"
                    ? prop.key.name
                    : prop.key.type === "Literal" &&
                        (typeof prop.key.value === "string" ||
                            typeof prop.key.value === "number")
                        ? String(prop.key.value)
                        : unsupported(prop.key, "object expression key");
                if (key === "__proto__") {
                    unsupported(prop.key, "object expression key");
                }
                return `${JSON.stringify(key)}: ${valueCode(prop.value, context)}`;
            })
                .join(", ")} })`;
        }
        if (node.type === "TemplateLiteral") {
            return `(${node.quasis
                .flatMap((part, index) => {
                const text = JSON.stringify(part.value.cooked);
                return index < node.expressions.length
                    ? [text, `$string(${valueCode(node.expressions[index], context)})`]
                    : [text];
            })
                .join(" + ")})`;
        }
        if (node.type === "CallExpression" &&
            !node.optional &&
            node.callee.type === "Identifier" &&
            helperImports.has(node.callee.name) &&
            !bindings.has(node.callee.name)) {
            return `${node.callee.name}(${node.arguments
                .map((argument) => valueCode(argument, context))
                .join(", ")})`;
        }
        if (node.type === "Identifier") {
            if (bindings.has(node.name))
                return node.name;
            if (node.name === "undefined")
                return "(void 0)";
        }
        if (node.type === "MemberExpression" &&
            !node.computed &&
            !node.optional &&
            node.property.type === "Identifier" &&
            namePattern.test(node.property.name)) {
            return `${valueCode(node.object, context)}.${node.property.name}`;
        }
        return unsupported(node, "data expression");
    }
    function escape(node, context, attribute = false) {
        if (node.type === "Literal" && typeof node.value === "string") {
            return node.value.replace(attribute ? attrPattern : textPattern, (character) => entities[character]);
        }
        const literal = primitive(node, context.bindings);
        if (literal)
            return String(literal.value);
        return {
            code: `${attribute ? "$escapeAttribute" : "$escape"}(${valueCode(node, context)})`,
        };
    }
    function attributes(tag, props, context, out) {
        if (tag !== "template" &&
            props?.type === "Literal" &&
            props.value === null) {
            return;
        }
        if (props?.type !== "ObjectExpression") {
            unsupported(props, "attributes");
        }
        const hasSpread = tag !== "template" &&
            props.properties.some((prop) => prop.type === "SpreadElement");
        const spreadProperties = [];
        const seen = new Set();
        for (const prop of props.properties) {
            if (hasSpread && prop.type === "SpreadElement") {
                spreadProperties.push(`...${valueCode(prop.argument, context)}`);
                continue;
            }
            if (prop.type !== "Property" ||
                prop.computed ||
                prop.method ||
                prop.kind !== "init") {
                unsupported(prop, "attribute syntax");
            }
            const name = prop.key.type === "Identifier"
                ? prop.key.name
                : prop.key.type === "Literal"
                    ? prop.key.value
                    : null;
            if (typeof name !== "string")
                unsupported(prop, "attribute name");
            if (isJSXMetadata(name, prop.value))
                continue;
            if (tag !== "template" && eventAttr.test(name)) {
                if (prop.value.type !== "ArrowFunctionExpression" &&
                    prop.value.type !== "FunctionExpression") {
                    valueCode(prop.value, context);
                }
                continue;
            }
            const kind = tag === "template"
                ? name === "shadowrootmode" && isString(prop.value, "open")
                    ? "property"
                    : shadowFlags.has(name)
                        ? "boolean"
                        : undefined
                : attrKind(tag, name);
            if (!kind || (!hasSpread && seen.has(name))) {
                unsupported(prop, `attribute ${name}`);
            }
            if (kind === "button-type" &&
                prop.value.type === "Literal" &&
                (typeof prop.value.value !== "string" ||
                    !buttonTypes.includes(prop.value.value))) {
                unsupported(prop.value, "button.type (expected button, submit, or reset)");
            }
            if (kind === "input-type" &&
                prop.value.type === "Literal" &&
                (typeof prop.value.value !== "string" ||
                    prop.value.value !== prop.value.value.toLowerCase())) {
                unsupported(prop.value, "input.type (expected a lowercase string)");
            }
            if (hasSpread) {
                spreadProperties.push(`${JSON.stringify(name)}: ${valueCode(prop.value, context)}`);
                continue;
            }
            seen.add(name);
            if (prop.value.type === "Literal" &&
                typeof prop.value.value === "string") {
                if (kind === "boolean" || kind === "hidden") {
                    if (kind === "hidden" && prop.value.value === "until-found") {
                        out.push(' hidden="until-found"');
                    }
                    else if (prop.value.value)
                        out.push(` ${name}=""`);
                    continue;
                }
                out.push(` ${name}="`, escape(prop.value, context, true), '"');
                continue;
            }
            const literal = primitive(prop.value, context.bindings);
            const html = literal && staticAttribute(name, kind, literal.value);
            if (html !== undefined) {
                if (html)
                    out.push(html);
                continue;
            }
            const value = valueCode(prop.value, context);
            // Inline the $attribute() branch these kinds take, so the name merges into the static markup.
            if (kind === "property") {
                out.push(` ${name}="`, { code: `$escapeAttribute(${value})` }, '"');
            }
            else if (kind === "attribute") {
                out.push({
                    code: `$optionalAttribute(${JSON.stringify(` ${name}="`)}, ${value})`,
                });
            }
            else {
                out.push({
                    code: `$attribute(${JSON.stringify(name)}, ${value}, ${JSON.stringify(kind)})`,
                });
            }
        }
        if (tag === "template" && !seen.has("shadowrootmode")) {
            unsupported(props, 'shadow template attributes (expected shadowrootmode: "open")');
        }
        if (!hasSpread)
            return;
        out.push({
            code: `$attributes(${JSON.stringify(tag)}, { ${spreadProperties.join(", ")} })`,
        });
    }
    function conditional(node, context, emit, out) {
        const testCode = valueCode(node.test, context);
        const yes = branchCode(emit, node.consequent, context);
        const no = branchCode(emit, node.alternate, context);
        out.push({ code: `(${testCode} ? ${yes} : ${no})` });
    }
    function isMapCall(node) {
        return (node.type === "CallExpression" &&
            !node.optional &&
            node.callee.type === "MemberExpression" &&
            !node.callee.computed &&
            !node.callee.optional &&
            node.callee.property.type === "Identifier" &&
            node.callee.property.name === "map");
    }
    function list(node, context, out) {
        if (node.type === "ConditionalExpression") {
            conditional(node, context, list, out);
        }
        else if (node.type === "ArrayExpression") {
            for (const item of node.elements) {
                if (!item)
                    unsupported(node, "sparse child list");
                child(item, context, out, false, true);
            }
        }
        else if (node.type === "Identifier" || node.type === "MemberExpression") {
            out.push({ code: `$children(${valueCode(node, context)})` });
        }
        else {
            out.push({ code: mappedChildren(node, context, childCode) });
        }
    }
    function mappedChildren(node, context, emit, asArray = false) {
        if (!isMapCall(node) || node.arguments.length !== 1) {
            unsupported(node, "child list");
        }
        const callback = node.arguments[0];
        if (callback.type !== "ArrowFunctionExpression" ||
            callback.async ||
            callback.params.length < 1 ||
            callback.params.length > 2 ||
            callback.body.type === "BlockStatement") {
            unsupported(callback, "list callback");
        }
        const items = valueCode(node.callee.object, context);
        const bindings = new Set(context.bindings);
        const params = callback.params.map((param) => dataBinding(param, bindings));
        const value = emit(callback.body, { ...context, bindings });
        const [item, index] = params;
        const indexBinding = index ? ` const ${index} = $index;` : "";
        const append = asArray ? `$result.push(${value});` : `$result += ${value};`;
        return `(() => {
    const $items = ${items};
    if (!$isArray($items)) throw new TypeError("Compiled Hydro SSR child lists must be dense arrays");
    let $result = ${asArray ? "[]" : '""'};
    const $length = $items.length;
    for (let $index = 0; $index < $length; $index++) {
      if (!($index in $items)) throw new TypeError("Compiled Hydro SSR child lists must be dense arrays");
      const ${item} = $items[$index];${indexBinding}
      ${append}
    }
    return $result;
  })()`;
    }
    function jsxProps(props, context, children) {
        if (!props || (props.type === "Literal" && props.value === null)) {
            return `{ children: ${jsxChildren(children, context)} }`;
        }
        if (props.type !== "ObjectExpression") {
            return `{ ...${valueCode(props, context)}, children: ${jsxChildren(children, context)} }`;
        }
        const properties = props.properties.map((prop) => {
            if (prop.type === "SpreadElement") {
                return `...${valueCode(prop.argument, context)}`;
            }
            if (prop.type !== "Property" ||
                prop.computed ||
                prop.method ||
                prop.kind !== "init") {
                unsupported(prop, "JSX component prop");
            }
            const key = prop.key.type === "Identifier"
                ? prop.key.name
                : prop.key.type === "Literal" && typeof prop.key.value === "string"
                    ? prop.key.value
                    : unsupported(prop.key, "JSX component prop name");
            if (key === "__proto__")
                unsupported(prop.key, "JSX component prop name");
            return isJSXMetadata(key, prop.value)
                ? null
                : `${JSON.stringify(key)}: ${valueCode(prop.value, context)}`;
        });
        return `{ ${[
            ...properties.filter((prop) => prop !== null),
            `children: ${jsxChildren(children, context)}`,
        ].join(", ")} }`;
    }
    function jsxChild(node, context) {
        if (node.type === "ConditionalExpression") {
            return `(${valueCode(node.test, context)} ? ${jsxChild(node.consequent, context)} : ${jsxChild(node.alternate, context)})`;
        }
        if (node.type === "ArrayExpression") {
            return jsxChildren(node.elements.map((item) => item ?? unsupported(node, "sparse child list")), context);
        }
        if (isMapCall(node))
            return mappedChildren(node, context, jsxChild, true);
        if (node.type === "CallExpression" &&
            !(node.callee.type === "Identifier" &&
                helperImports.has(node.callee.name) &&
                !context.bindings.has(node.callee.name))) {
            return `$rendered(${childCode(node, context)})`;
        }
        return valueCode(node, context);
    }
    function jsxChildren(children, context) {
        const values = children.map((item) => item.type === "SpreadElement"
            ? `...${jsxChild(item.argument, context)}`
            : jsxChild(item, context));
        return `[${values.join(", ")}]`;
    }
    function child(node, context, out, shadowAllowed = false, listAllowed = false) {
        if (node.type === "SpreadElement") {
            return list(node.argument, context, out);
        }
        if (node.type === "ConditionalExpression") {
            return conditional(node, context, (branch, scope, branchOut) => child(branch, scope, branchOut, false, listAllowed), out);
        }
        if (listAllowed && (node.type === "ArrayExpression" || isMapCall(node))) {
            return list(node, context, out);
        }
        if (node.type === "AwaitExpression" && context.stream) {
            out.push({
                code: `$escape(await ${valueCode(node.argument, context)})`,
                boundary: node,
            });
            return;
        }
        if (node.type === "Identifier" && context.childBindings?.has(node.name)) {
            out.push({ code: `$children(${node.name})` });
            return;
        }
        if (node.type !== "CallExpression") {
            out.push(escape(node, context));
            return;
        }
        if (node.optional || node.callee.type !== "Identifier") {
            unsupported(node, "child call");
        }
        const { name } = node.callee;
        if (helperImports.has(name) && !context.bindings.has(name)) {
            out.push(escape(node, context));
            return;
        }
        if (name === "template" && context.template) {
            const [props, ...children] = node.arguments;
            if (!shadowAllowed) {
                unsupported(node, "shadow template (expected the first child of a custom-element host)");
            }
            out.push("<template");
            attributes("template", props, context, out);
            out.push(">");
            for (const item of children)
                child(item, context, out);
            out.push("</template>");
            return;
        }
        const factory = importedFactory ?? "h";
        if (name === factory) {
            const [tag, props, ...children] = node.arguments;
            if (tag?.type === "ObjectExpression") {
                const [property] = tag.properties;
                if (node.arguments.length !== 1 ||
                    tag.properties.length !== 1 ||
                    property.type !== "Property" ||
                    property.computed ||
                    property.method ||
                    property.kind !== "init" ||
                    !((property.key.type === "Identifier" &&
                        property.key.name === "children") ||
                        isString(property.key, "children"))) {
                    unsupported(node, "fragment (expected h({ children: [...] }))");
                }
                return list(property.value, context, out);
            }
            if (tag?.type === "Identifier" && tag.name === factory) {
                if (props?.type !== "Literal" || props.value !== null) {
                    unsupported(node, "fragment props (expected null)");
                }
                for (const item of children)
                    child(item, context, out, false, true);
                return;
            }
            if (!importedFactory &&
                tag?.type === "Identifier" &&
                declarations.has(tag.name) &&
                !context.bindings.has(tag.name)) {
                unsupported(tag, `injected h component call (use ${tag.name}(h, ...) or import h from "hydro-js")`);
            }
            if (importedFactory && tag?.type === "Identifier") {
                if (context.bindings.has(tag.name)) {
                    unsupported(tag, "dynamic JSX component");
                }
                if (componentImports.has(tag.name)) {
                    out.push({
                        code: `$childMarkup(${tag.name}(${jsxProps(props, context, children)}))`,
                    });
                    return;
                }
                if (component(tag.name, node).length > 1) {
                    unsupported(node, "JSX component arity");
                }
                out.push({
                    code: `$render_${tag.name}(${jsxProps(props, context, children)})`,
                });
                return;
            }
            if (tag?.type !== "Literal" ||
                typeof tag.value !== "string" ||
                (!tags.has(tag.value) &&
                    !voidTags.has(tag.value) &&
                    !customTag.test(tag.value))) {
                unsupported(node, "element tag");
            }
            const tagName = tag.value;
            out.push(`<${tagName}`);
            attributes(tagName, props, context, out);
            out.push(">");
            if (voidTags.has(tagName)) {
                if (children.length) {
                    unsupported(node, `children on void element ${tagName}`);
                }
                return;
            }
            const shadowHost = customTag.test(tagName);
            for (let index = 0; index < children.length; index++) {
                child(children[index], context, out, index === 0 && shadowHost, true);
            }
            out.push(`</${tagName}>`);
            return;
        }
        if (context.bindings.has(name))
            unsupported(node, "dynamic component");
        if (componentImports.has(name)) {
            const args = node.arguments.map((argument) => valueCode(argument, context));
            out.push({ code: `$childMarkup(${name}(${args.join(", ")}))` });
            return;
        }
        const params = component(name, node);
        if (params.length !== node.arguments.length) {
            unsupported(node, "component arity");
        }
        const args = params.flatMap((param, index) => {
            const argument = node.arguments[index];
            if (param !== "h" && param !== "template") {
                return valueCode(argument, context);
            }
            if (argument.type !== "Identifier" ||
                argument.name !== param ||
                (param === "template" && !context.template)) {
                unsupported(argument, `component ${param} argument`);
            }
            return [];
        });
        out.push({ code: `$render_${name}(${args.join(", ")})` });
    }
    function component(name, reference) {
        const declaration = declarations.get(name);
        if (reference && declaration?.async) {
            unsupported(reference, "streaming child component");
        }
        const existing = compiled.get(name);
        if (existing === null)
            unsupported(reference, "recursive component");
        if (existing)
            return existing.params;
        const statements = declaration?.body.body;
        const returned = statements?.at(-1);
        if (!declaration ||
            declaration.generator ||
            returned?.type !== "ReturnStatement" ||
            !returned.argument) {
            unsupported(reference ?? declaration, `component ${name} (expected a single return)`);
        }
        const [first, second] = declaration.params;
        if (!importedFactory &&
            (first?.type !== "Identifier" || first.name !== "h")) {
            unsupported(declaration, "component parameters (expected h, optional template, then data)");
        }
        const template = !importedFactory &&
            second?.type === "Identifier" &&
            second.name === "template";
        const injected = importedFactory
            ? []
            : template
                ? ["h", "template"]
                : ["h"];
        const bindings = new Set();
        const childBindings = new Set();
        const values = declaration.params
            .slice(injected.length)
            .map((param) => dataBinding(param, bindings, childBindings));
        const context = {
            bindings: new Set([...moduleBindings, ...bindings]),
            template,
            stream: declaration.async,
            childBindings,
        };
        const locals = statements
            .slice(0, -1)
            .map((statement) => {
            if (statement.type !== "VariableDeclaration" ||
                statement.kind !== "const") {
                unsupported(statement, `component ${name} (expected const declarations and a single return)`);
            }
            return `  ${defineConstants(statement, context)}\n`;
        })
            .join("");
        const params = [...injected, ...values];
        compiled.set(name, null);
        const pieces = [];
        child(returned.argument, context, pieces);
        const result = declaration.async
            ? streamMarkup(pieces)
            : `  return ${concatenate(pieces)};`;
        const code = `${declaration.async ? "async function*" : "function"} $render_${name}(${values.join(", ")}) {\n${locals}${result}\n}`;
        compiled.set(name, { params, code });
        return params;
    }
    const selected = entries.map((name) => {
        if (onlyExports && !exported.has(name)) {
            throw new SyntaxError(`${filename ?? "Hydro SSR"}: ${name} is not an exported component`);
        }
        const local = exported.get(name) ?? name;
        component(local);
        return { local: `$render_${local}`, name };
    });
    const magic = new MagicString(source, { filename });
    let end = 0;
    for (const statement of body) {
        magic.remove(end, statement.start);
        end = statement.end;
        const node = declarationOf(statement);
        const renderer = node?.type === "FunctionDeclaration" &&
            node.id &&
            compiled.get(node.id.name);
        if (renderer)
            magic.overwrite(statement.start, end, `${renderer.code}\n\n`);
        else if (constants.has(statement)) {
            magic.overwrite(statement.start, end, `${constants.get(statement)}\n`);
        }
        else if (preservedImports.has(statement))
            magic.appendRight(end, "\n");
        else
            magic.remove(statement.start, end);
    }
    magic.remove(end, source.length);
    const prelude = runtimePrelude([
        ...constants.values(),
        ...Array.from(compiled.values(), (entry) => entry?.code ?? ""),
    ]);
    if (prelude)
        magic.prepend(`${prelude}\n`);
    for (const local of new Set(selected.map((entry) => entry.local))) {
        magic.append(`Object.defineProperty(${local}, Symbol.for(${JSON.stringify(compiledSSRKey)}), { value: true });\n`);
    }
    magic.append(`export { ${selected
        .map(({ local, name }) => `${local} as ${name}`)
        .join(", ")} };\n`);
    return {
        code: magic.toString(),
        map: filename && sourceMap
            ? magic.generateMap({ source: filename, includeContent: true })
            : null,
    };
}

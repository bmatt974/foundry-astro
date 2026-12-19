/**
 * The little of a DOM the form scripts of the themes use, built from
 * the HTML a theme really prints. No dependency: it reads our own
 * well-formed markup, not the web's.
 */
type Listener = { run: (event: FakeEvent) => void; once: boolean };

interface FakeEvent {
    target: FakeElement;
    preventDefault(): void;
}

const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr']);

const decode = (text: string): string => text
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export class FakeElement {
    readonly tag: string;
    readonly attributes: Map<string, string>;
    readonly children: FakeElement[] = [];
    parentNode: FakeElement | null = null;
    text = '';
    value = '';
    checked = false;
    disabled = false;
    focused = false;
    wasReset = false;
    private readonly listeners: Record<string, Listener[]> = {};

    constructor(tag: string, attributes: Map<string, string>) {
        this.tag = tag;
        this.attributes = attributes;
        this.value = attributes.get('value') ?? '';
    }

    get textContent(): string { return this.text; }
    set textContent(text: string) { this.children.length = 0; this.text = text; }
    get className(): string { return this.attributes.get('class') ?? ''; }
    set className(names: string) { this.attributes.set('class', names); }
    set tabIndex(index: number) { this.attributes.set('tabindex', String(index)); }
    /** Of `data-*` attributes of one word. */
    get dataset(): Record<string, string> {
        return Object.fromEntries([...this.attributes].filter(([name]) => name.startsWith('data-')).map(([name, value]) => [name.slice(5), value]));
    }
    createElement(tag: string): FakeElement { return new FakeElement(tag, new Map()); }
    replaceChildren(...children: FakeElement[]): void {
        this.textContent = '';
        children.forEach((child) => { child.parentNode = this; this.children.push(child); });
    }
    before(element: FakeElement): void {
        element.parentNode = this.parentNode;
        this.parentNode!.children.splice(this.parentNode!.children.indexOf(this), 0, element);
    }
    remove(): void { this.parentNode!.children.splice(this.parentNode!.children.indexOf(this), 1); }

    get parentElement(): FakeElement | null { return this.parentNode; }
    get name(): string { return this.attributes.get('name') ?? ''; }
    get hidden(): boolean { return this.attributes.has('hidden'); }
    set hidden(on: boolean) { if (on) { this.attributes.set('hidden', ''); } else { this.attributes.delete('hidden'); } }
    get classList(): { contains(name: string): boolean; remove(name: string): void } {
        const names = this.className.split(/\s+/);
        return { contains: (name) => names.includes(name), remove: (name) => { this.className = names.filter((one) => one !== name).join(' '); } };
    }
    get elements(): Record<string, FakeElement> {
        return Object.fromEntries(this.all().filter((element) => element.name !== '').map((element) => [element.name, element]));
    }

    getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
    setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
    removeAttribute(name: string): void { this.attributes.delete(name); }
    hasAttribute(name: string): boolean { return this.attributes.has(name); }
    focus(): void { this.focused = true; }
    reset(): void { this.wasReset = true; }
    addEventListener(type: string, run: Listener['run'], options?: { once?: boolean }): void {
        (this.listeners[type] ??= []).push({ run, once: options?.once === true });
    }
    /** Runs the listeners; true when one of them prevented the default. */
    dispatch(type: string): boolean {
        let prevented = false;
        const listeners = this.listeners[type] ?? [];
        this.listeners[type] = listeners.filter(({ once }) => !once);
        listeners.forEach(({ run }) => run({ target: this, preventDefault() { prevented = true; } }));

        return prevented;
    }

    all(): FakeElement[] { return this.children.flatMap((child) => [child, ...child.all()]); }
    querySelectorAll(selector: string): FakeElement[] {
        return this.all().filter((element) => selector.split(',').some((one) => element.matches(one.trim(), this)));
    }
    querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }
    closest(selector: string): FakeElement | null {
        return this.matches(selector, null) ? this : this.parentNode?.closest(selector) ?? null;
    }

    private matches(selector: string, scope: FakeElement | null): boolean {
        const steps = selector.split(/\s*>\s*/);
        let element: FakeElement | null = this;
        for (const step of steps.reverse()) {
            if (element === null || (step === ':scope' ? element !== scope : !element.matchesStep(step))) {
                return false;
            }
            element = element.parentNode;
        }
        return true;
    }

    private matchesStep(step: string): boolean {
        const parts = step.match(/^[a-z]+|\.[\w-]+|\[[^\]]+\]/g) ?? [];
        if (parts.join('') !== step) {
            throw new Error(`selector not supported by the test DOM: ${step}`);
        }
        return parts.every((part) => {
            if (part.startsWith('.')) {
                return this.classList.contains(part.slice(1));
            }
            if (!part.startsWith('[')) {
                return this.tag === part;
            }
            const [, name, operator, expected] = /^\[([\w-]+)(?:(\^?=)"([^"]*)")?\]$/.exec(part)!;
            const actual = this.getAttribute(name);
            return actual !== null && (operator === undefined || (operator === '=' ? actual === expected : actual.startsWith(expected)));
        });
    }
}

export function parse(html: string): FakeElement {
    const root = new FakeElement('body', new Map());
    let current = root;
    for (const [token, closing, tag, attributes] of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-z][a-z0-9]*)((?:\s+[^\s=>\/]+(?:="[^"]*"|='[^']*'|=[^\s>]+)?)*)\s*\/?>|[^<]+/gi)) {
        if (tag === undefined) {
            current.text += decode(token);
        } else if (closing) {
            if (current.tag !== tag) {
                throw new Error(`</${tag}> closes <${current.tag}>`);
            }
            current = current.parentNode!;
        } else {
            const element = new FakeElement(tag, new Map([...attributes.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, decode(value ?? '')])));
            element.parentNode = current;
            current.children.push(element);
            if (!VOID.has(tag)) {
                current = element;
            }
        }
    }
    for (const select of root.querySelectorAll('select')) {
        select.value = select.querySelector('option')?.value ?? '';
    }

    return root;
}

/** The successful controls of a form, as a browser posts them; the pressed button is the caller's. */
export function formData(form: FakeElement): FormData {
    const data = new FormData();
    for (const field of form.all()) {
        const type = field.getAttribute('type');
        if (field.name === '' || !['input', 'select', 'textarea'].includes(field.tag) || type === 'submit' || (type === 'checkbox' && !field.checked)) {
            continue;
        }
        data.append(field.name, field.value);
    }

    return data;
}

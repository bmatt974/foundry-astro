// Contact and subscribe forms, sent in place. Without this module they
// post like any form and the website answers with a page.

const ask = async (url, options) => {
    const response = await fetch(url, { ...options, headers: { Accept: 'application/json' } });
    return response.status === 200 ? response.json() : {};
};

const canSend = window.fetch && window.FormData && window.URLSearchParams;

for (const panel of canSend ? document.querySelectorAll('.form-panel') : []) {
    const form = panel.querySelector('form');
    const opened = form.querySelector('[name="opened"]');
    const button = form.querySelector('button');
    const output = panel.querySelector('output'); // a live region by nature
    const url = form.getAttribute('action');

    const tell = (sentence) => {
        output.textContent = sentence;
        output.tabIndex = -1;
        output.focus();
    };

    form.addEventListener('focusin', async () => {
        const query = new URLSearchParams({ form: form.querySelector('[name="form"]').value });
        try {
            opened.value = (await ask(`${url}?${query}`)).opened ?? '';
        } catch { /* the form goes without it */ }
    }, { once: true });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (button.disabled) return;
        const body = new URLSearchParams(new FormData(form));
        button.disabled = true;

        let answer = {};
        try {
            answer = await ask(url, { method: 'POST', body });
        } catch { /* told below */ }

        button.disabled = false;
        opened.value = ''; // good for one attempt
        if (answer?.received === true) {
            form.reset();
            form.hidden = true;
            tell(answer.note);
        } else {
            tell(output.dataset.unsent);
        }
    });
}

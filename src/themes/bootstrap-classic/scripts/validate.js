/**
 * Form submission for the scripts under /forms/
 */
(function () {
  "use strict";

  if (!window.fetch || !window.URLSearchParams || !window.FormData) return;

  function request(action, options) {
    options.headers = { 'X-Requested-With': 'XMLHttpRequest' };
    return fetch(action, options).then(function (response) {
      if (response.status !== 200) {
        throw new Error(response.status + ' ' + response.statusText);
      }
      return response.text();
    });
  }

  // Adds an alert above the form, in place of the one before.
  function display(thisForm, type, role, text) {
    let alert = document.createElement('div');
    if (thisForm.alertElement) thisForm.alertElement.remove();
    alert.className = 'alert alert-' + type;
    alert.setAttribute('role', role);
    alert.setAttribute('tabindex', '-1');
    alert.textContent = text;
    thisForm.before(alert);
    thisForm.alertElement = alert;
    alert.focus();
  }

  document.querySelectorAll('form[action^="/forms/"]').forEach(function (form) {
    let formTime = form.querySelector('input[name="form_time"]');
    let submit = form.querySelector('button[type="submit"]');
    let action = form.getAttribute('action');
    let started = false;

    form.addEventListener('focusin', function () {
      if (started) return;
      started = true;
      let formKey = form.querySelector('input[name="form_key"]').value;
      request(action + '?form_key=' + encodeURIComponent(formKey), { method: 'GET' })
        .then(function (data) { formTime.value = data.trim(); })
        .catch(function () { formTime.value = ''; });
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (submit.disabled) return;
      let formData = new URLSearchParams(new FormData(form));
      submit.disabled = true;

      request(action, { method: 'POST', body: formData })
        .then(function (data) {
          if (data.trim() !== 'OK') throw new Error(data);
          form.reset();
          form.hidden = true;
          display(form, 'success', 'status', form.getAttribute('data-success'));
        })
        .catch(function () { display(form, 'danger', 'alert', form.getAttribute('data-error')); })
        .finally(function () {
          submit.disabled = false;
          formTime.value = '';
        });
    });
  });
})();

/**
 * @file
 * Submits the contact form and the Simplenews blocks in the page, with
 * Drupal AJAX commands for answers. Without it the browser posts them.
 *
 * May load after the behaviors were attached to the page: attaches
 * itself too, each form being processed once.
 */

( ( Drupal ) => {
  'use strict';

  // A browser that cannot send the form from here posts it by itself.
  if ( ! [ 'fetch', 'FormData', 'URLSearchParams' ].every( ( name ) => name in window ) ) {
    return;
  }

  const commands = {
    // Sets the value of a field of the form.
    invoke( form, { selector, method, args } ) {
      const field = form.querySelector( selector );
      if ( field && method === 'val' ) {
        field.value = args[ 0 ];
      }
    },
    // Shows a message in the messages region, alone.
    message( form, { message, messageOptions: { type } } ) {
      const wrapper = document.createElement( 'div' );
      wrapper.setAttribute( 'class', `messages messages--${ type }` );
      wrapper.setAttribute( 'role', type === 'error' ? 'alert' : 'status' );
      wrapper.setAttribute( 'data-drupal-message-type', type );
      wrapper.setAttribute( 'tabindex', '-1' );
      wrapper.textContent = message;
      region( form ).replaceChildren( wrapper );
      wrapper.focus();
      if ( type === 'status' ) {
        form.reset();
        form.hidden = true;
      }
    },
  };

  // The region the layout keeps hidden while there is nothing to say.
  const region = ( form ) => {
    let list = document.querySelector( '[data-drupal-messages]' );
    if ( ! list ) {
      list = document.querySelector( '[data-drupal-messages-fallback]' );
      if ( ! list ) {
        list = document.createElement( 'div' );
        form.before( list );
      }
      list.removeAttribute( 'data-drupal-messages-fallback' );
      list.setAttribute( 'data-drupal-messages', '' );
      list.classList.remove( 'hidden' );
    }
    return list;
  };

  const settings = JSON.parse( document.querySelector( '[data-drupal-selector="drupal-settings-json"]' ).textContent );

  const failure = [ { command: 'message', message: settings.ajaxError, messageOptions: { type: 'error' } } ];

  const ajax = ( form, data ) =>
    window
      .fetch( `${ form.getAttribute( 'action' ) }?_wrapper_format=drupal_ajax`, {
        method: 'POST',
        body: new URLSearchParams( data ),
      } )
      .then( ( response ) => response.json().then( ( list ) => ( { list, ok: response.status === 200 } ) ) );

  const run = ( form, list ) =>
    list.forEach( ( item ) => commands[ item.command ]?.( form, item ) );

  Drupal.behaviors = Drupal.behaviors || {};

  const behavior = {
    attach( context ) {
      context.querySelectorAll( '.contact-form, .simplenews-subscriber-form' ).forEach( ( form ) => {
        if ( form.hasAttribute( 'data-once' ) ) return;
        form.setAttribute( 'data-once', 'contact-message' );

        const time = form.querySelector( '[name="honeypot_time"]' );
        const submit = form.querySelector( '.form-submit' );

        form.addEventListener( 'focusin', () => {
          ajax( form, {
            form_build_id: form.querySelector( '[name="form_build_id"]' ).value,
            form_id: form.querySelector( '[name="form_id"]' ).value,
            _triggering_element_name: 'honeypot_time',
          } ).then( ( { list, ok } ) => ok && run( form, list ) ).catch( () => {} );
        }, { once: true } );

        form.addEventListener( 'submit', ( event ) => {
          event.preventDefault();
          if ( submit.disabled ) return;
          const data = new FormData( form );
          data.append( submit.name, submit.value );
          submit.disabled = true;

          ajax( form, data )
            // Only an explicit status message on a 200 says it was sent.
            .then( ( { list, ok } ) => {
              const sent = ok && list.some( ( item ) => item.command === 'message' && item.messageOptions.type === 'status' );
              return sent ? list : failure;
            } )
            .catch( () => failure )
            .then( ( list ) => {
              submit.disabled = false;
              time.value = '';
              run( form, list );
            } );
        } );
      } );
    },
  };

  Drupal.behaviors.contactMessage = behavior;
  behavior.attach( document );
} )( ( window.Drupal = window.Drupal || {} ) );

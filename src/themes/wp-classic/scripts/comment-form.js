/**
 * Sends the comment-style forms without leaving the page, and writes
 * the answer in the response output of the form. Browsers that cannot run
 * this post the form the usual way.
 */
( function ( window, document ) {
	'use strict';

	var l10n = JSON.parse( document.querySelector( 'script[data-l10n]' ).getAttribute( 'data-l10n' ) );

	var fields = {
		contact: { form: 'comment_form', time: 'comment_time', error: l10n.contact },
		subscriber: { form: 'subscriber_form', time: 'subscriber_time', error: l10n.subscriber },
	};

	function request( method, url, data, done ) {
		var xhr = new window.XMLHttpRequest();
		xhr.open( method, url, true );
		xhr.setRequestHeader( 'X-Requested-With', 'XMLHttpRequest' );
		if ( data ) {
			xhr.setRequestHeader( 'Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8' );
		}
		xhr.onreadystatechange = function () {
			var answer = null;
			if ( xhr.readyState !== 4 ) {
				return;
			}
			try {
				answer = JSON.parse( xhr.responseText );
			} catch ( error ) {}
			done( xhr.status === 200 && answer && answer.success === true ? answer.data || {} : null );
		};
		xhr.send( data );
	}

	function RespondForm( form, names ) {
		this.form = form;
		this.names = names;
		this.url = form.getAttribute( 'action' );
		this.output = form.querySelector( '.wpcf7-response-output' );
		this.sending = false;
		this.timed = false;
		form.addEventListener( 'focusin', this.start.bind( this ) );
		form.addEventListener( 'submit', this.send.bind( this ) );
	}

	RespondForm.prototype.field = function ( name ) {
		return this.form.elements[ this.names[ name ] ];
	};

	RespondForm.prototype.start = function ( event ) {
		var time = this.field( 'time' );
		if ( this.timed || event.target === this.output || ! window.XMLHttpRequest ) {
			return;
		}
		this.timed = true;
		request( 'GET', this.url + '?' + this.names.form + '=' + encodeURIComponent( this.field( 'form' ).value ), null, function ( data ) {
			if ( data && data.time ) {
				time.value = data.time;
			}
		} );
	};

	RespondForm.prototype.send = function ( event ) {
		var self = this;
		if ( ! window.FormData || ! window.URLSearchParams || ! window.XMLHttpRequest ) {
			return;
		}
		event.preventDefault();
		if ( self.sending ) {
			return;
		}
		self.toggle( true );
		request( 'POST', self.url, new window.URLSearchParams( new window.FormData( self.form ) ).toString(), function ( data ) {
			self.toggle( false );
			self.field( 'time' ).value = '';
			// The form stays: the next message needs a time of its own.
			self.timed = false;
			if ( data && data.message ) {
				self.form.reset();
				self.respond( 'sent', 'status', data.message );
			} else {
				self.respond( 'failed', 'alert', self.names.error );
			}
		} );
	};

	RespondForm.prototype.toggle = function ( sending ) {
		this.sending = sending;
		this.form.querySelector( '.submit' ).disabled = sending;
	};

	RespondForm.prototype.respond = function ( status, role, message ) {
		this.form.setAttribute( 'data-status', status );
		this.output.removeAttribute( 'aria-hidden' );
		this.output.setAttribute( 'role', role );
		this.output.setAttribute( 'tabindex', '-1' );
		this.output.textContent = message;
		this.output.focus();
	};

	Array.prototype.forEach.call( document.querySelectorAll( '.comment-respond > .comment-form' ), function ( form ) {
		new RespondForm( form, form.elements[ fields.contact.form ] ? fields.contact : fields.subscriber );
	} );
} )( window, document );

let statusInterval;

let xiosk = {
  addNewUrl() {
    let newUrl = $('#new-url').val();
    if (!newUrl) return;

    // Call appendUrl with just the URL, so it uses default settings (10s, 10 cycles)
    xiosk.appendUrl(newUrl);
    $('#new-url').val('');
  },

  // MODIFIED: Now accepts duration and cycles as arguments
  appendUrl(url, duration, cycles) {
    let tmpUrl = $('#template-url').contents().clone();

    $(tmpUrl).find('a').attr('href', url).html(url);

    // If duration and cycles are provided from config, set them.
    if (duration) {
      $(tmpUrl).find('.duration-input').val(duration);
    }
    if (cycles != null) {
      $(tmpUrl).find('.cycles-input').val(cycles);
    }

    $('#urls .list-group').append(tmpUrl);
  },

  // MODIFIED: Now passes the full item data to appendUrl
  renderPage(data) {
    if (data && data.urls) {
      $('#urls .list-group').empty();
      $.each(data.urls, (index, item) => {
        // Pass all the data (url, duration, cycles) to the updated function
        xiosk.appendUrl(item.url, item.duration, item.cycles);
      });
    }
  },

  // Helper to toggle button loading state
  toggleLoading($btn, isLoading, loadingText = "Processing...") {
    if (isLoading) {
      $btn.data('original-html', $btn.html());
      $btn.prop('disabled', true);
      $btn.html(`<span class="spinner-border spinner-border-sm" aria-hidden="true"></span> ${loadingText}`);
    } else {
      $btn.prop('disabled', false);
      $btn.html($btn.data('original-html')); // Restore original look
    }
  },

  updatePowerBtn(isRunning) {
    const $btn = $('#toggle-kiosk');

    if ($btn.prop('disabled') && $btn.text().includes('...')) return;

    $btn.prop('disabled', false);

    if (isRunning) {
      $btn.removeClass('btn-success btn-secondary').addClass('btn-warning');
      $btn.html('STOP');
      $btn.attr('data-action', 'stop');
    } else {
      $btn.removeClass('btn-warning btn-secondary').addClass('btn-success');
      $btn.html('START');
      $btn.attr('data-action', 'start');
    }
  },

  checkStatus() {
    $.getJSON('/services/status')
      .done((data) => {
        xiosk.updatePowerBtn(data.running);
      })
      .fail((xhr) => {
        if (xhr.status === 401) {
          xiosk.handleLogout(); // Auth expired
        } else if (!$('#toggle-kiosk').prop('disabled')) {
          $('#toggle-kiosk').addClass('btn-secondary').prop('disabled', true).text('Offline');
        }
      });
  },

  showStatus(xhr) {
    let tmpErr = $('#template-err').contents().clone();
    let msg = xhr.responseText || xhr.message || "Unknown error";

    if (xhr.status === 200) {
      tmpErr.removeClass('alert-danger').addClass('alert-success');
    }

    tmpErr.html(msg);
    $('#urls').append(tmpErr);
    setTimeout(_ => { tmpErr.remove() }, 5000);
  },

  // --- Auth Handlers ---
  handleLogin(e) {
    e.preventDefault();
    const $btn = $('#login-btn');
    const password = $('#login-password').val();

    xiosk.toggleLoading($btn, true, "Logging in...");
    $('#login-error').addClass('d-none');

    $.ajax({
      url: '/login',
      type: 'POST',
      data: JSON.stringify({ password: password }),
      contentType: 'application/json',
      success: () => {
        xiosk.initApp(); // successful login, load app
        $('#login-password').val('');
      },
      error: (xhr) => {
        $('#login-error').removeClass('d-none').text(xhr.responseText || "Login failed");
        xiosk.toggleLoading($btn, false);
      }
    });
  },

  handleLogout(e) {
    if (e) e.preventDefault();
    $.post('/logout').always(() => {
      // Clear app interval and transition to login
      if (statusInterval) clearInterval(statusInterval);

      $('#main-dashboard').addClass('d-none');
      $('#login-screen').removeClass('d-none');

      const $btn = $('#login-btn');
      xiosk.toggleLoading($btn, false); // resetting login btn
    });
  },

  handleChangePassword() {
    const oldPwd = $('#old-password').val();
    const newPwd = $('#new-password').val();
    const $btn = $('#submit-change-pwd');
    const $err = $('#change-pwd-error');
    const $succ = $('#change-pwd-success');

    if (newPwd.length < 4) {
      $err.removeClass('d-none').text("New password too short.");
      return;
    }

    xiosk.toggleLoading($btn, true, "Saving...");
    $err.addClass('d-none');
    $succ.addClass('d-none');

    $.ajax({
      url: '/change-password',
      type: 'POST',
      data: JSON.stringify({ oldPassword: oldPwd, newPassword: newPwd }),
      contentType: 'application/json',
      success: () => {
        $succ.removeClass('d-none').text("Password changed! Please log in again.");
        setTimeout(() => {
          $('#changePasswordModal').modal('hide');
          xiosk.handleLogout(); // Requires re-login
        }, 2000);
      },
      error: (xhr) => {
        $err.removeClass('d-none').text(xhr.responseText || "Failed to change password.");
      },
      complete: () => {
        xiosk.toggleLoading($btn, false);
      }
    });
  },

  // Load the app data if authenticated
  initApp() {
    // First try to fetch config to see if we're authenticated
    $.getJSON('/config')
      .done((data) => {
        // We are authenticated!
        $('#login-screen').addClass('d-none');
        $('#main-dashboard').removeClass('d-none');

        xiosk.renderPage(data);
        xiosk.checkStatus();

        if (statusInterval) clearInterval(statusInterval);
        statusInterval = setInterval(xiosk.checkStatus, 5000);
      })
      .fail((xhr) => {
        // Show login screen
        $('#main-dashboard').addClass('d-none');
        $('#login-screen').removeClass('d-none');
      });
  }
};

$(document).ready(() => {

  // Initial auth check
  xiosk.initApp();

  // --- Auth Events ---
  $('#login-form').on('submit', xiosk.handleLogin);
  $('#logout-btn').on('click', xiosk.handleLogout);
  $('#submit-change-pwd').on('click', xiosk.handleChangePassword);

  // Reset modal on close
  $('#changePasswordModal').on('hidden.bs.modal', function () {
    $('#change-password-form')[0].reset();
    $('#change-pwd-error').addClass('d-none');
    $('#change-pwd-success').addClass('d-none');
  });

  // --- Dashboard Events ---
  $('#add-url').on('click', xiosk.addNewUrl);
  $('#new-url').on('keyup', (e) => { if (e.key === 'Enter') xiosk.addNewUrl(); });

  $('#urls').on('click', 'button.btn-close', (e) => {
    $(e.target).closest('li.list-group-item').remove();
  });

  // MODIFIED: The #execute handler now saves all settings correctly
  $('#execute').on('click', function (e) {
    const $btn = $(this);
    xiosk.toggleLoading($btn, true, "Applying...");

    let config = {};
    config.urls = [];
    $('li.list-group-item').each((index, item) => {
      // Now collecting all data: url, duration, and cycles
      const url = $(item).find('a').attr('href');
      const duration = parseInt($(item).find('.duration-input').val()) || 10;
      const cycles = parseInt($(item).find('.cycles-input').val()) ?? 10;

      config.urls.push({
        url: url,
        duration: duration,
        cycles: cycles
      });
    });

    $.ajax({
      url: '/config',
      type: 'POST',
      data: JSON.stringify(config),
      contentType: "application/json; charset=utf-8",
      success: (data) => {
        xiosk.showStatus({ status: 200, responseText: data });
      },
      error: (xhr) => {
        if (xhr.status === 401) {
          xiosk.handleLogout();
        } else {
          xiosk.showStatus(xhr);
        }
      },
      complete: () => {
        xiosk.toggleLoading($btn, false);
      }
    });
  });

  $('#toggle-kiosk').on('click', function () {
    const $btn = $(this);
    const action = $btn.attr('data-action');

    if (action === 'stop' && !confirm("Stop the Kiosk display?")) return;

    const loadText = action === 'start' ? "Starting..." : "Stopping...";
    xiosk.toggleLoading($btn, true, loadText);

    $.ajax({
      url: '/services/' + action,
      type: 'POST',
      success: (data) => {
        xiosk.showStatus({ status: 200, responseText: data });
      },
      error: (xhr) => {
        if (xhr.status === 401) {
          xiosk.handleLogout();
        } else {
          xiosk.showStatus(xhr);
        }
      },
      complete: () => {
        setTimeout(() => { xiosk.toggleLoading($btn, false); }, 500);
      }
    });
  });
});

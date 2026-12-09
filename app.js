// CARTEL Attendance System - Client helpers
document.addEventListener('DOMContentLoaded', () => {
  // Highlight active nav is already server-side
  // Prevent double form submit on attendance
  const form = document.getElementById('attendance-form');
  if (form) {
    form.addEventListener('submit', function () {
      const buttons = form.querySelectorAll('button[type="submit"]');
      buttons.forEach(b => {
        b.disabled = true;
        b.textContent = 'Submitting...';
      });
    });
  }
});

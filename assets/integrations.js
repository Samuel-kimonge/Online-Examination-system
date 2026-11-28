(() => {
  const client = window.ExamOS;
  if (!client?.configured) return;

  const page = window.location.pathname;
  const reportError = (error, button) => {
    const message = error instanceof Error ? error.message : 'The request could not be completed.';
    if (button) button.title = message;
    console.error('ExamOS request failed:', message);
    return message;
  };

  async function currentUser() {
    const { data: { session } } = await client.supabase.auth.getSession();
    return session?.user ?? null;
  }

  async function initializeLogin() {
    const formFields = document.querySelectorAll('input[readonly]');
    const email = formFields[0];
    const password = formFields[1];
    const button = document.getElementById('auth-button');
    if (!email || !password || !button) return;

    email.readOnly = false;
    email.value = '';
    email.type = 'email';
    email.placeholder = 'Institutional email';
    email.autocomplete = 'username';
    password.readOnly = false;
    password.value = '';
    password.placeholder = 'Password';
    password.autocomplete = 'current-password';

    let selectedRole = 'student';
    document.getElementById('role-candidate')?.addEventListener('click', () => { selectedRole = 'student'; });
    document.getElementById('role-proctor')?.addEventListener('click', () => { selectedRole = 'proctor'; });
    button.addEventListener('click', async () => {
      if (!email.value.trim() || !password.value) {
        button.title = 'Enter your institutional email and password.';
        return;
      }
      button.disabled = true;
      try {
        const { profile } = await client.signIn(email.value.trim(), password.value);
        if (profile.role !== selectedRole && profile.role !== 'admin') {
          throw new Error('This account does not have the selected role.');
        }
        window.location.assign(profile.role === 'student' ? '/dashboard' : '/proctor');
      } catch (error) {
        reportError(error, button);
        button.disabled = false;
      }
    });
  }

  async function initializeDashboard() {
    const user = await currentUser();
    if (!user) {
      window.location.replace('/login');
      return;
    }
    try {
      const exams = await client.api('/api/exams');
      const exam = Array.isArray(exams) ? exams[0] : null;
      const button = document.getElementById('enterRoomBtn');
      if (!exam || !button) {
        if (button) {
          button.disabled = true;
          button.title = 'No published exam is currently available for this account.';
        }
        return;
      }
      const title = document.querySelector('h3');
      if (title) title.textContent = `${exam.course_code}: ${exam.title}`;
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const session = await client.api('/api/sessions', {
            method: 'POST',
            body: { exam_id: exam.id },
          });
          sessionStorage.setItem('examos.sessionId', session.id);
          window.location.assign('/exam');
        } catch (error) {
          reportError(error, button);
          button.disabled = false;
        }
      });
    } catch (error) {
      reportError(error, document.getElementById('enterRoomBtn'));
    }
  }

  async function initializeExam() {
    const sessionId = sessionStorage.getItem('examos.sessionId');
    if (!sessionId) {
      window.location.replace('/dashboard');
      return;
    }
    let questions;
    try {
      questions = await client.api(`/api/sessions/${sessionId}/questions`);
    } catch (error) {
      reportError(error);
      return;
    }
    if (!Array.isArray(questions) || questions.length === 0) return;

    const group = document.getElementById('options-group');
    const questionCard = group?.closest('.bg-surface-container');
    const title = questionCard?.querySelector('h2');
    const prompt = questionCard?.querySelector('.text-body-md p');
    const codeSample = questionCard?.querySelector('pre')?.closest('.bg-surface-container-lowest');
    if (!group || !questionCard || !title) return;
    if (codeSample) codeSample.hidden = true;

    let index = 0;
    let saveQueue = Promise.resolve();
    const renderQuestion = () => {
      const question = questions[index];
      title.textContent = question.prompt;
      if (prompt) prompt.textContent = question.prompt;
      const options = Array.isArray(question.options) ? question.options : [];
      const cards = [...group.querySelectorAll('.option-card')];
      options.forEach((option, optionIndex) => {
        let card = cards[optionIndex];
        if (!card && cards[0]) {
          card = cards[0].cloneNode(true);
          group.append(card);
          cards.push(card);
        }
        if (!card) return;
        card.hidden = false;
        const input = card.querySelector('input');
        const label = card.querySelector('p');
        const optionValue = typeof option === 'object' && option !== null
          ? (option.value ?? option.label ?? String.fromCharCode(65 + optionIndex))
          : String.fromCharCode(65 + optionIndex);
        const optionText = typeof option === 'object' && option !== null
          ? (option.text ?? option.label ?? JSON.stringify(option))
          : String(option);
        input.name = `exam_${question.question_id}`;
        input.value = String(optionValue);
        input.checked = question.response === optionValue;
        if (label) label.textContent = optionText;
        const optionName = card.querySelector('.font-label-md');
        if (optionName) optionName.textContent = `OPTION ${String.fromCharCode(65 + optionIndex)}`;
      });
      cards.slice(options.length).forEach(card => { card.hidden = true; });
      const counter = document.querySelector('.scroll-smooth.no-scrollbar')?.previousElementSibling?.querySelector('span');
      if (counter) counter.textContent = `Question ${index + 1} of ${questions.length}`;
      const percent = questionCard.querySelector('.bg-primary-container.h-full');
      if (percent) percent.style.width = `${Math.round(((index + 1) / questions.length) * 100)}%`;
    };

    window.selectOption = (input) => {
      group.querySelectorAll('.option-card').forEach(card => {
        card.classList.remove('bg-primary-container/20', 'shadow-inner');
        card.classList.add('bg-surface-container-high');
      });
      input.closest('.option-card')?.classList.add('bg-primary-container/20', 'shadow-inner');
      const status = document.getElementById('autosave-tag');
      if (status) status.textContent = 'Saving...';
      const question = questions[index];
      saveQueue = saveQueue.then(() => client.api(
        `/api/sessions/${sessionId}/answers/${question.question_id}`,
        { method: 'PUT', body: { response: input.value } },
      )).then(() => {
        question.response = input.value;
        if (status) status.textContent = 'Auto-saved just now';
      }).catch(error => reportError(error));
    };

    const navButtons = [...document.querySelectorAll('button')];
    navButtons.find(button => button.textContent.includes('Next Question'))?.addEventListener('click', () => {
      if (index < questions.length - 1) { index += 1; renderQuestion(); }
    });
    navButtons.find(button => button.textContent.trim() === 'Previous')?.addEventListener('click', () => {
      if (index > 0) { index -= 1; renderQuestion(); }
    });
    window.confirmSubmitModal = async () => {
      if (!window.confirm('Submit this exam now? This action cannot be undone.')) return;
      try {
        await saveQueue;
        await client.api(`/api/sessions/${sessionId}/submit`, { method: 'POST', body: {} });
        window.location.assign('/audit');
      } catch (error) {
        reportError(error);
      }
    };
    renderQuestion();
  }

  async function initializeAudit() {
    const sessionId = sessionStorage.getItem('examos.sessionId');
    if (!sessionId) return;
    try {
      const receipt = await client.api(`/api/sessions/${sessionId}/receipt`);
      const item = Array.isArray(receipt) ? receipt[0] : receipt;
      if (item?.receipt_hash) {
        const hash = document.getElementById('subHash');
        if (hash) hash.textContent = item.receipt_hash;
      }
    } catch (error) {
      reportError(error);
    }
  }

  async function initializeProctor() {
    const user = await currentUser();
    if (!user) {
      window.location.replace('/login');
      return;
    }
    try {
      const sessions = await client.api('/api/proctor/sessions');
      window.ExamOS.proctorSessions = Array.isArray(sessions) ? sessions : [];
      document.querySelectorAll('.candidate-card').forEach((card, index) => {
        const session = window.ExamOS.proctorSessions[index];
        if (session) card.dataset.sessionId = session.session_id;
      });
      const originalHandler = window.handleIntervention;
      window.handleIntervention = (button, message) => {
        const card = button?.closest('.candidate-card');
        const sessionId = card?.dataset.sessionId;
        if (sessionId) {
          const eventType = /Warning/i.test(message) ? 'warning'
            : /Locked|Freeze/i.test(message) ? 'freeze'
            : /Ping/i.test(message) ? 'focus_ping' : 'note';
          client.api('/api/proctor/events', {
            method: 'POST',
            body: { session_id: sessionId, event_type: eventType, details: { message } },
          }).catch(error => reportError(error, button));
        }
        originalHandler?.(button, message);
      };
    } catch (error) {
      reportError(error);
    }
  }

  if (page.includes('secure_authentication_identity_verification')) initializeLogin();
  else if (page.includes('student_dashboard_exam_readiness') || page === '/dashboard') initializeDashboard();
  else if (page.includes('live_exam_workspace_locked_os') || page === '/exam') initializeExam();
  else if (page.includes('post_exam_submission_integrity_audit') || page === '/audit') initializeAudit();
  else if (page.includes('teacher_proctor_live_invigilation_console') || page === '/proctor') initializeProctor();
})();
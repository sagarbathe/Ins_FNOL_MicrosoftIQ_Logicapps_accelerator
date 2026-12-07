"use strict";
let csrf = "";
let busy = false;
let loading = false;
let teamsContext = null;
let historyRequest = 0;
let escalationDraft = null;
let escalationBusy = false;
let intakeOperator = false;
let recoveryBusy = false;
let suggestedQuestionCase = null;
const inTeams = document.body.dataset.teams === "true";
const byId = (id) => document.getElementById(id);
function status(text) { byId("status").textContent = text; }
async function api(path, body) {
  const headers = {};
  if (inTeams) headers.Authorization = `Bearer ${await microsoftTeams.authentication.getAuthToken()}`;
  const options = {headers, credentials: inTeams ? "omit" : "same-origin"};
  if (body !== undefined) {
    options.method = "POST";
    headers["Content-Type"] = "application/json";
    if (!inTeams) headers["X-CSRF-Token"] = csrf;
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "Request failed.");
  return result;
}
function append(role, text) {
  const block = document.createElement("article");
  const label = document.createElement("strong");
  label.textContent = role;
  const content = document.createElement("pre");
  content.textContent = text;
  block.append(label, content);
  byId("conversation").append(block);
  return block;
}
function showConsents(links, pending) {
  byId("consent").replaceChildren();
  for (const url of links) {
    const link = document.createElement("a");
    link.href = url;
    link.textContent = "Authorize this Microsoft connection";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const paragraph = document.createElement("p");
    paragraph.append(link);
    byId("consent").append(paragraph);
  }
  byId("resume").hidden = !pending;
}
function renderScreening(email, processing) {
  const container = byId("email-screening");
  container.replaceChildren();
  const notice = document.createElement("p");
  notice.className = "screening-notice";
  notice.textContent = email.notice;
  const phase = document.createElement("p");
  phase.className = "screening-processing";
  phase.textContent = `Processing: ${processing.phase}`;
  container.append(notice, phase);
  const triage = email.triage;
  if (!triage) {
    const pending = document.createElement("p");
    pending.textContent = "Initial screening is pending or requires operator recovery.";
    container.append(pending);
    return;
  }
  const urgency = document.createElement("p");
  urgency.className = triage.urgency === "urgent" ? "screening-urgency urgent" : "screening-urgency";
  urgency.textContent = `Urgency: ${triage.urgency}`;
  container.append(urgency);
  function section(title, items, empty, className = "") {
    const block = document.createElement("section");
    block.className = `screening-section ${className}`.trim();
    const heading = document.createElement("h3");
    heading.textContent = title;
    block.append(heading);
    if (items.length) {
      const list = document.createElement("ul");
      for (const text of items) {
        const item = document.createElement("li");
        item.textContent = text;
        list.append(item);
      }
      block.append(list);
    } else {
      const message = document.createElement("p");
      message.textContent = empty;
      block.append(message);
    }
    container.append(block);
  }
  section("Summary", [triage.summary]);
  section("Severity evidence", triage.severity_evidence, "No severity evidence identified in the email.");
  section("Potential narrative fraud indicators",
    triage.fraud_indicators.map((item) => `${item.indicator}: "${item.evidence}"`),
    "No potential narrative fraud indicators identified.",
    triage.fraud_indicators.length ? "screening-fraud" : "");
  section("Possible subrogation", [
    triage.subrogation.candidate ? "Potential recovery identified - requires human review." : "Not identified.",
    ...triage.subrogation.evidence
  ]);
  section("Next steps", triage.next_steps, "No next steps provided.");
  section("Unknowns", triage.unknowns, "No unknowns listed in this screening.");
}
function renderSuggestedQuestions(email) {
  const container = byId("question-groups");
  container.replaceChildren();
  const references = new Map();
  for (const match of `${email?.subject || ""}\n${email?.visible_text || ""}`.matchAll(/\bPOL-?\d{4,12}\b/gi)) {
    if (!references.has(match[0].toUpperCase())) references.set(match[0].toUpperCase(), match[0]);
  }
  const policy = references.size === 1 ? [...references.values()][0] : null;
  const subject = policy || (email ? "the policy referenced in this email" : "this case");
  byId("question-context").textContent = policy
    ? `Policy reference from the email (unverified): ${policy}`
    : references.size > 1
      ? "Multiple policy references appear in the email. Review and specify the intended policy before sending."
      : "No unique policy reference was identified. Confirm the policy number before requesting policy-specific details.";
  const groups = [
    ["Policyholder and policy details", [
      `Get policyholder and policy details for ${subject}, including status, effective dates, insured vehicles, coverage limits and deductibles. Cite the records and flag any mismatch with the email.`,
      `What other policies and previous claims are linked to the policyholder for ${subject}? Keep this reported incident separate from existing claims and do not invent a claim ID.`,
      `Are there existing fraud signals or recovery flags relevant to ${subject}? Separate recorded findings from unverified email statements and distinguish unavailable data from no matching records.`
    ]],
    ["Coverage and next steps", [
      `For the incident reported for ${subject}, what policy wording, exclusions, endorsements and deductible rules should I review? Cite the guidance and identify which terms are actually recorded for this policy.`,
      `What reporting requirements, missing information and adjuster-assignment steps should I review for ${subject} and the reported incident? Cite the guidance and recommend the next actions for human review.`,
      `Does the email about ${subject} warrant further fraud screening or third-party recovery review? Compare the narrative with the relevant procedures, cite the evidence and identify what a human must verify.`
    ]],
    ["Current referral guidance", [
      `Who currently handles SIU referrals relevant to ${subject}? Verify the routing from the complete source email, cite it and report the sent and effective dates. If it cannot be verified, say so and do not guess a recipient.`
    ]]
  ];
  for (const [title, questions] of groups) {
    const group = document.createElement("div");
    group.className = "question-group";
    const heading = document.createElement("h3");
    heading.textContent = title;
    group.append(heading);
    for (const question of questions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "question-suggestion";
      button.textContent = question;
      group.append(button);
    }
    container.append(group);
  }
  byId("suggested-questions").hidden = false;
}
async function loadConversation() {
  const requestId = ++historyRequest;
  const caseId = byId("case").value;
  byId("conversation").replaceChildren();
  escalationDraft = null;
  byId("escalation-confirm").hidden = true;
  byId("escalation-review").textContent = "";
  byId("email-recovery").hidden = true;
  byId("no-delivery").checked = false;
  for (const id of ["escalation-recipient", "escalation-subject", "escalation-body"]) byId(id).value = "";
  byId("email-intake").hidden = true;
  byId("email-screening").replaceChildren();
  byId("email-source").textContent = "";
  byId("suggested-questions").hidden = true;
  byId("question-groups").replaceChildren();
  byId("question-context").textContent = "";
  if (suggestedQuestionCase !== null) {
    byId("question").value = "";
    suggestedQuestionCase = null;
  }
  showConsents([], false);
  loading = true;
  byId("send").disabled = true;
  byId("resume").disabled = true;
  try {
    if (!caseId) return;
    const [result, source] = await Promise.all([
      api(`/api/cases/${encodeURIComponent(caseId)}/conversation`),
      api(`/api/cases/${encodeURIComponent(caseId)}/intake`)
    ]);
    if (requestId !== historyRequest) return;
    if (source.intake) {
      const email = source.intake;
      byId("email-intake").hidden = false;
      byId("email-recovery").hidden = !intakeOperator;
      byId("email-source").textContent = `From: ${email.sender}\nSubject: ${email.subject}\nReceived: ${email.received_at}\n\n${email.visible_text}`;
      renderScreening(email, source.processing);
    }
    renderSuggestedQuestions(source.intake);
    for (const message of result.messages) {
      append(message.role === "user" ? "You" : "Agent", message.text);
    }
    showConsents(result.consent_links, result.pending_consent);
    status(result.pending_consent ? "Complete authorization, then resume." : "Your private case conversation is ready.");
    return true;
  } catch (error) {
    if (requestId === historyRequest) status(error.message);
  } finally {
    if (requestId === historyRequest) {
      loading = false;
      byId("send").disabled = false;
      byId("resume").disabled = false;
    }
  }
}
async function send(resume) {
  if (busy || loading) return;
  busy = true;
  byId("send").disabled = true;
  byId("resume").disabled = true;
  byId("case").disabled = true;
  const message = byId("question").value.trim();
  const caseId = byId("case").value;
  if (!caseId) {
    status("No case is assigned. An administrator must grant case access.");
    busy = false;
    byId("send").disabled = false;
    byId("resume").disabled = false;
    byId("case").disabled = false;
    return;
  }
  if (!resume) append("You", message);
  status("Retrieving with your delegated authorization...");
  try {
    const body = resume ? {case_id: caseId, resume: true} : {case_id: caseId, message};
    const result = await api("/api/chat", body);
    if (result.text) {
      const answer = append("Agent", result.text);
      answer.scrollIntoView({behavior: "smooth", block: "start"});
    }
    showConsents(result.consent_links, result.consent_links.length > 0);
    if (!resume) byId("question").value = "";
    status(result.consent_links.length ? "Complete sign-in in the authorization window, then resume." : "Private response received.");
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
    byId("send").disabled = false;
    byId("resume").disabled = false;
    byId("case").disabled = false;
  }
}
byId("question-form").addEventListener("submit", (event) => {
  event.preventDefault();
  send(false);
});
byId("resume").addEventListener("click", () => send(true));
byId("case").addEventListener("change", loadConversation);
byId("suggested-questions").addEventListener("click", (event) => {
  const suggestion = event.target.closest(".question-suggestion");
  if (!suggestion) return;
  if (busy || loading) {
    status("Wait for the current case request to finish before choosing another question.");
    return;
  }
  byId("question").value = suggestion.textContent.trim();
  suggestedQuestionCase = byId("case").value;
  byId("question").focus();
  status("Suggested question added. Review or edit it, then select Investigate privately to send.");
});
byId("logout").addEventListener("click", async () => {
  try { await api("/logout", {}); window.location.assign("/"); }
  catch (error) { status(error.message); }
});
async function start() {
  byId("workspace").hidden = true;
  byId("conversation").replaceChildren();
  showConsents([], false);
  byId("case").replaceChildren();
  try {
    if (inTeams) {
      await microsoftTeams.app.initialize();
      teamsContext = await microsoftTeams.app.getContext();
      const applyTheme = (theme) => {
        document.body.dataset.theme = theme;
      };
      applyTheme(teamsContext.app.theme);
      microsoftTeams.app.registerOnThemeChangeHandler(applyTheme);
    }
    const me = await api("/api/me");
    intakeOperator = me.email_operator === true;
    csrf = me.csrf;
    if (byId("login")) byId("login").hidden = true;
    if (byId("teams-login")) byId("teams-login").hidden = true;
    byId("logout").hidden = inTeams;
    byId("workspace").hidden = false;
    const result = await api("/api/cases");
    for (const item of result.cases) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = `${item.id} - ${item.title}`;
      byId("case").append(option);
    }
    const requested = teamsContext?.page?.subPageId;
    if (requested) {
      if (!result.cases.some((item) => item.id === requested)) {
        byId("case").value = "";
        status("You are not assigned to the requested case. Select an authorized case.");
        return;
      }
      byId("case").value = requested;
    }
    if (!result.cases.length) {
      status("No case is assigned. An administrator must grant case access.");
      return;
    }
    const loaded = await loadConversation();
    if (loaded && !me.integrations_ready) status("Private case loaded. Deployment acceptance is incomplete; integration errors will be shown explicitly.");
  } catch (error) {
    status(error.message);
    if (byId("teams-login")) byId("teams-login").hidden = false;
  }
}
if (byId("teams-login")) byId("teams-login").addEventListener("click", start);
byId("escalation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (escalationBusy || busy || loading || !byId("case").value) return;
  escalationBusy = true;
  escalationDraft = null;
  byId("escalation-confirm").hidden = true;
  const caseId = byId("case").value;
  try {
    const draft = await api(`/api/cases/${encodeURIComponent(caseId)}/escalation/preview`, {
      recipient: byId("escalation-recipient").value,
      subject: byId("escalation-subject").value, body: byId("escalation-body").value
    });
    if (byId("case").value !== caseId) return;
    byId("escalation-review").textContent =
      `Status: ${draft.phase}\nTo: ${draft.recipient}\nSubject: ${draft.subject}\n\n${draft.body}`;
    if (draft.phase === "preview") {
      escalationDraft = {...draft, caseId};
      byId("escalation-confirm").hidden = false;
    }
    status("Review the exact immutable preview. Nothing was sent by this preview.");
  } catch (error) { status(error.message); }
  finally { escalationBusy = false; }
});
byId("escalation-confirm").addEventListener("click", async () => {
  if (escalationBusy || !escalationDraft || escalationDraft.caseId !== byId("case").value) return;
  escalationBusy = true;
  byId("escalation-confirm").disabled = true;
  const draft = escalationDraft;
  try {
    const result = await api(`/api/cases/${encodeURIComponent(draft.caseId)}/escalation/confirm`, {
      draft_id: draft.id, confirmation_token: draft.confirmation_token, confirmed: true
    });
    status(`Microsoft Graph accepted the email to ${result.recipient}. This is not a delivery receipt.`);
  } catch (error) { status(error.message); }
  finally {
    escalationDraft = null;
    byId("escalation-confirm").hidden = true;
    byId("escalation-confirm").disabled = false;
    escalationBusy = false;
  }
});
byId("runs-export").addEventListener("click", async () => {
  const caseId = byId("case").value;
  if (!caseId) return;
  try {
    const report = await api(`/api/cases/${encodeURIComponent(caseId)}/runs`);
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type: "application/json"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${caseId}-my-runs.json`;
    link.click();
    URL.revokeObjectURL(url);
    status(report.limited ? "Report exported; the explicit 1000-record limit was reached." : "Your private run report was exported.");
  } catch (error) { status(error.message); }
});
for (const [id, action] of [
  ["reconcile-delivery", "reconcile"], ["retry-screening", "retry_screening"],
  ["retry-notification", "retry_notification"]
]) {
  byId(id).addEventListener("click", async () => {
    const caseId = byId("case").value;
    if (!caseId || !intakeOperator || recoveryBusy) return;
    if (action === "retry_notification" && !byId("no-delivery").checked) {
      status("Verify no delivery before confirming a notification retry.");
      return;
    }
    recoveryBusy = true;
    try {
      const result = await api(`/api/cases/${encodeURIComponent(caseId)}/recovery`, {
        action, confirmed: true, confirmed_no_delivery: byId("no-delivery").checked
      });
      status(result.status === "delivery_reconciled"
        ? "Existing card delivery reconciled. Nothing was resent."
        : "Recovery accepted. Refresh the case after the workflow finishes; do not submit another recovery.");
    } catch (error) { status(error.message); }
    finally { recoveryBusy = false; }
  });
}
start();

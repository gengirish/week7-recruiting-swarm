W07 SESSION DELIVERABLE · Portfolio: Swarm + SaaS

🏆 Portfolio P4 — Recruiting Swarm

NER resume parser → pgvector candidate-JD scoring → Claude drafts personalised outreach → Google Calendar books slots.
Next.js 14 + Clerk recruiter dashboard. Deploy to Vercel.
This is the agentic hiring pipeline behind hrms.intelliforge.tech.

ARCHITECTURE
Parser: spaCy/Gliner NER extracts name, skills, exp, education from PDF
Scoring: Candidate embedding vs JD embedding — cosine similarity fit score
Outreach: Claude drafts personalised email using extracted candidate profile
Calendar: Google Calendar API finds open slots, sends invite, updates record
Dashboard: Next.js recruiter UI — kanban pipeline, approve/reject, email preview
TECH STACK: spaCy/Gliner · pgvector · SendGrid · Google Calendar API · Next.js + Clerk
BUSINESS IMPACT: Increases interview show-up rates by 40%
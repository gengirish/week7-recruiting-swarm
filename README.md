# Recruiting Swarm (P4)

An agentic hiring pipeline. It takes a resume, turns it into a structured profile, scores it against a job description, drafts personalised outreach, and books the interview. A recruiter approves each email in a Next.js dashboard before it is sent.

**Status:** planning. There is no application code yet.

- [problem-statement.md](problem-statement.md): the W07 brief.
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md): the architecture, data model, build phases and how each phase is verified.
- [.claude/skills/](.claude/skills/): Claude Code project skills used while building.

## Planned stack
- Next.js 16 with Clerk for the recruiter dashboard.
- Vercel Workflow runs the pipeline.
- Claude extracts the resume profile and drafts the outreach email.
- Voyage AI embeddings, stored in pgvector on Neon Postgres via Prisma.
- SendGrid sends email.
- Google Calendar finds open slots and books interviews.
- Deployed on Vercel.

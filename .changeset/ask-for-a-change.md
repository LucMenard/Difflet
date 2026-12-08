---
"leafdiff": minor
---

**Ask for a change** beside Review with Sprocket: describe a change in your own words, choose the context to give (the diff, the findings, the conversation, only the file you are viewing) and where the agent works. **On this computer**, the change waits in the checkout: read it, push it as a commit, open the checkout, ask for another change on top of it, or discard it. **On the pull request branch**, LeafDiff pushes it as one commit once the agent is done, on top of any new commits of the branch; if they conflict, nothing is pushed and the change waits here. Your own pull requests default to the branch, others' to this computer, and pushing to someone else's branch needs a tick and never goes on their new commits. A fix you push by hand now goes on new commits of the branch too, instead of being refused.

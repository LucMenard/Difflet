---
"leafdiff": minor
---

Update a pull request from its target branch. When it lacks commits of its target, the Overview says so (**3 commits behind main**) with an **Update with merge** button. Its menu offers the other way, **Update with rebase**, and the way you pick is remembered for the repository. On someone else's pull request only a merge is offered, and LeafDiff says it adds a merge commit to their branch. A rebase would rewrite it. GitLab updates a merge request by rebase only, so there it is offered on your own merge requests. The host does the update, and only while the branch is still at the commit you see. If the branch conflicts with its target, LeafDiff says so and links to the host to resolve it.

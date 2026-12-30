// The fixed set of plain-language queries for `search_operations` (SPEC-061 AC-8). Each is what a
// person or an AI might type, with the operation it should find. The expectations come from what
// each operation does, never from what the ranker returns. New operations add their queries.
//
// At least two queries per domain that has public operations (AC-8), checked by the test.
export const SEARCH_QUERIES: readonly { readonly query: string; readonly expect: string }[] = [
  // issue
  { query: 'create an issue', expect: 'issue.create' },
  { query: 'make a new ticket', expect: 'issue.create' },
  { query: 'change the status of an issue', expect: 'issue.update' },
  { query: 'assign an issue to someone', expect: 'issue.update' },
  { query: 'set the priority of an issue', expect: 'issue.update' },
  { query: 'delete an issue', expect: 'issue.delete' },
  { query: 'restore a deleted issue', expect: 'issue.restore' },
  { query: 'list issues', expect: 'issue.list' },
  { query: 'how many issues are there', expect: 'issue.count' },
  { query: 'group issues by status', expect: 'issue.groupBy' },
  { query: 'show the details of one issue', expect: 'issue.get' },
  { query: 'move an issue to another team', expect: 'issue.moveTeam' },
  { query: 'permanently delete an issue', expect: 'issue.purge' },
  { query: 'edit the description of an issue', expect: 'issue.updateDescription' },
  { query: 'create many issues at once', expect: 'issue.bulkCreate' },
  { query: 'issues in the trash', expect: 'issue.listDeleted' },
  // triage
  { query: 'show the triage queue', expect: 'triage.list' },
  { query: 'accept an issue from triage', expect: 'triage.accept' },
  { query: 'decline an incoming issue', expect: 'triage.decline' },
  { query: 'snooze an issue in triage', expect: 'triage.snooze' },
  // comment
  { query: 'add a comment', expect: 'comment.create' },
  { query: 'edit a comment', expect: 'comment.update' },
  { query: 'resolve a comment thread', expect: 'comment.resolve' },
  { query: 'react with an emoji', expect: 'reaction.set' },
  { query: 'show the comments on an issue', expect: 'comment.list' },
  { query: 'delete a comment', expect: 'comment.delete' },
  // team
  { query: 'create a team', expect: 'team.create' },
  { query: 'join a team', expect: 'team.join' },
  { query: 'leave a team', expect: 'team.leave' },
  { query: 'suggest a key for a new team', expect: 'team.suggestKey' },
  { query: 'turn on estimates for a team', expect: 'team.setEstimates' },
  { query: 'change how cycles work for a team', expect: 'team.updateCycleSettings' },
  // user
  { query: 'who am I', expect: 'user.me' },
  { query: 'list the people in the workspace', expect: 'user.list' },
  { query: 'change someone’s role to admin', expect: 'user.setRole' },
  { query: 'update my profile name', expect: 'user.updateProfile' },
  { query: 'change my password', expect: 'user.changePassword' },
  { query: 'sign out my other sessions', expect: 'session.revokeOthers' },
  // invite
  { query: 'invite someone by email', expect: 'invite.create' },
  { query: 'cancel an invite', expect: 'invite.revoke' },
  // label
  { query: 'create a label', expect: 'label.create' },
  { query: 'archive a label', expect: 'label.archive' },
  { query: 'show all labels', expect: 'label.list' },
  // status
  { query: 'add a new workflow status', expect: 'status.create' },
  { query: 'change the order of the statuses', expect: 'status.reorder' },
  // project
  { query: 'create a project', expect: 'project.create' },
  { query: 'how far along is a project', expect: 'project.progress' },
  // milestone
  { query: 'add a milestone to a project', expect: 'milestone.create' },
  { query: 'remove a milestone', expect: 'milestone.delete' },
  // cycle
  { query: 'show the progress of a cycle', expect: 'cycle.progress' },
  { query: 'list the cycles of a team', expect: 'cycle.list' },
  // relation
  { query: 'mark one issue as blocking another', expect: 'relation.create' },
  { query: 'list the related issues', expect: 'relation.list' },
  // attachment
  { query: 'attach a link to an issue', expect: 'attachment.createLink' },
  { query: 'upload a file to an issue', expect: 'attachment.createFile' },
  // view
  { query: 'save a custom view', expect: 'view.create' },
  { query: 'list my views', expect: 'view.list' },
  // document
  { query: 'write a new document', expect: 'document.create' },
  { query: 'add a link to a project', expect: 'resourceLink.create' },
  // personal
  { query: 'add an issue to my favorites', expect: 'favorite.add' },
  { query: 'change how a list is displayed', expect: 'viewPreference.set' },
  // draft
  { query: 'save an unfinished issue as a draft', expect: 'draft.save' },
  { query: 'throw away a draft', expect: 'draft.discard' },
  // template
  { query: 'what issue templates do we have', expect: 'template.list' },
  { query: 'make a template for bug reports', expect: 'template.create' },
  // workspace
  { query: 'rename the workspace', expect: 'workspace.update' },
  { query: 'workspace name and logo', expect: 'workspace.get' },
  // platform
  { query: 'create an API key', expect: 'apiKey.create' },
  { query: 'can members create API keys', expect: 'apiSettings.get' },
];

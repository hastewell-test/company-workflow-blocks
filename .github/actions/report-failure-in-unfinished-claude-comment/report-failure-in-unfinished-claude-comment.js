"use strict";
const path = require("path");

const actionFolder = process.env.CLAUDE_CODE_ACTION_PATH;
const token = process.env.GITHUB_TOKEN;

const importFromAction = (file) => import(path.join(actionFolder, file));

async function commentsWhereTheActionWrites(octokit, context, isPullRequestReviewCommentEvent) {
  const { owner, repo } = context.repository;
  if (isPullRequestReviewCommentEvent(context)) {
    return octokit.rest.paginate(octokit.rest.pulls.listReviewComments, {
      owner, repo, pull_number: context.entityNumber, per_page: 100,
    });
  }
  return octokit.rest.paginate(octokit.rest.issues.listComments, {
    owner, repo, issue_number: context.entityNumber, per_page: 100,
  });
}

async function main() {
  const { parseGitHubContext, isEntityContext, isPullRequestReviewCommentEvent } = await importFromAction(
    "src/github/context.ts",
  );
  const { createOctokit } = await importFromAction("src/github/api/client.ts");
  const { createJobRunLink } = await importFromAction("src/github/operations/comments/common.ts");
  const { updateCommentLink } = await importFromAction("src/entrypoints/update-comment-link.ts");

  const context = parseGitHubContext();
  if (!isEntityContext(context)) {
    console.log(`The event ${context.eventName} has no issue or pull request, so Claude has no comment to finish`);
    return;
  }
  const octokit = createOctokit(token);
  const { owner, repo } = context.repository;
  const linkToThisRun = createJobRunLink(owner, repo, context.runId);
  const comments = await commentsWhereTheActionWrites(octokit, context, isPullRequestReviewCommentEvent);
  const unfinishedComments = comments.filter(
    (comment) => comment.user?.type === "Bot" && comment.body?.includes(linkToThisRun),
  );
  if (unfinishedComments.length === 0) {
    console.log("No comment of this workflow run is unfinished, so there is no failure to report");
    return;
  }
  for (const comment of unfinishedComments) {
    console.log(`Reporting the failure in comment ${comment.id}, which the job of Claude Code Action left unfinished`);
    await updateCommentLink({
      commentId: comment.id,
      githubToken: token,
      context,
      octokit,
      claudeSuccess: false,
      prepareSuccess: true,
    });
  }
}

main().catch((error) => {
  console.log(error.stack ?? error.message);
  process.exit(1);
});

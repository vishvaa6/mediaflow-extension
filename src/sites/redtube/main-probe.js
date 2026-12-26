// RedTube on-demand MAIN-world probe executed via chrome.scripting.executeScript({world:'MAIN'}).
// Replaces legacy DOM <script src="js/get-main-data.js"> injection.

export function probeRedTubeMain() {
  let mediaDefinitions = [];
  try {
    const list = window.page_params?.generalVideoConfig?.mainRoll?.mediaDefinition;
    if (Array.isArray(list)) mediaDefinitions = list;
  } catch {}
  return {site: 'redtube', mediaDefinitions, videoTitle: document.title || ''};
}

probeRedTubeMain();

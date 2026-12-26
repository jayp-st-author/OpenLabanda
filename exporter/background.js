// Click the toolbar button on a BandLab page to open the panel. What starts without a click is in quiet.js.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  // Readable elsewhere than on BandLab only because this click grants `activeTab`.
  const onBandLab = tab.url?.startsWith('https://www.bandlab.com/');
  if (!onBandLab) {
    await chrome.action.setBadgeText({ tabId: tab.id, text: '?' });
    await chrome.action.setTitle({ tabId: tab.id, title: 'Open your project or your Library on www.bandlab.com first, then click here' });
    return;
  }
  // MAIN: the panel must share the page's window to see the sign-in header the page itself sends.
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', files: ['openlabanda-exporter.js'] });
});

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
serverDir = fso.GetParentFolderName(WScript.ScriptFullName)
scriptPath = fso.BuildPath(serverDir, "history-server.mjs")

nodeExe = "node.exe"
If WScript.Arguments.Count > 0 Then
  If Len(Trim(WScript.Arguments(0))) > 0 Then
    nodeExe = WScript.Arguments(0)
  End If
End If

shell.CurrentDirectory = serverDir
shell.Run """" & nodeExe & """ """ & scriptPath & """", 0, False

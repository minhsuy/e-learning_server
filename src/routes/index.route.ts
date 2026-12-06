import adminRouter from './admin.route'
import categoryRouter from './category.route'
import certificateRouter from './certificate.route'
import chapterRouter from './chapter.route'
import commentRouter from './comment.route'
import conversationRouter from './conversation.route'
import couponRouter from './coupon.route'
import courseRouter from './course.route'
import enrollmentRouter from './enrollment.route'
import favoriteCourseRouter from './favoriteCourse.route'
import lessonRouter from './lesson.route'
import messageRouter from './message.route'
import notificationRouter from './notification.route'
import orderRouter from './order.route'
import progressRouter from './progress.route'
import publicRouter from './public.route'
import questionRouter from './question.route'
import quizRouter from './quiz.route'
import quizSubmissionRouter from './quizSubmission.route'
import ratingRouter from './rating.route'
import teacherRouter from './teacher.route'
import usersRouter from './user.route'
import leaderboardRouter from './leaderboard.route'
import videoRouter from './video.route'
import codingExerciseRouter from './codingExercise.route'
import recommendationRouter from './recommendation.route'
import learningPathRouter from './learningPath.route'
import studyReminderRouter from './studyReminder.route'
import aiTutorRouter from './aiTutor.route'

export const indexRoutes = (app: any) => {
  app.use('/api/v1/ai-tutor', aiTutorRouter)
  app.use('/api/ai-tutor', aiTutorRouter)
  app.use('/api/users', usersRouter)
  app.use('/api/leaderboard', leaderboardRouter)
  app.use('/api/videos', videoRouter)
  app.use('/api/recommendations', recommendationRouter)
  app.use('/api/learning-paths', learningPathRouter)
  app.use('/api/study-reminders', studyReminderRouter)
  app.use('/api/admin', adminRouter)
  app.use('/api/teacher', teacherRouter)
  app.use('/api/courses', courseRouter)
  app.use('/api/categories', categoryRouter)
  app.use('/api/chapters', chapterRouter)
  app.use('/api/lessons', lessonRouter)
  app.use('/api/coupons', couponRouter)
  app.use('/api/orders', orderRouter)
  app.use('/api/progress', progressRouter)
  app.use('/api/enrollments', enrollmentRouter)
  app.use('/api/comments', commentRouter)
  app.use('/api/ratings', ratingRouter)
  app.use('/api/favorites', favoriteCourseRouter)
  app.use('/api/notifications', notificationRouter)
  app.use('/api/quiz', quizRouter)
  app.use('/api/questions', questionRouter)
  app.use('/api/submissions', quizSubmissionRouter)
  app.use('/api/coding-exercises', codingExerciseRouter)
  app.use('/api/certificates', certificateRouter)
  app.use('/api/public', publicRouter)
  app.use('/api/conversations', conversationRouter)
  app.use('/api/messages', messageRouter)
}
